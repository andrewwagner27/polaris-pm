/**
 * ShowMojo → Modus webhook receiver.
 *
 * Validates the HMAC-SHA256 signature ShowMojo attaches to every request,
 * then upserts the lead/showing payload into the leasing_pipeline table.
 *
 * Required secrets (set in Supabase Dashboard → Edge Functions → Secrets):
 *   SHOWMOJO_WEBHOOK_SECRET  — the signing secret from ShowMojo's Leads Webhook
 *                              settings page (showmojo.com/settings/export → Leads
 *                              Webhook section). Copy the value ShowMojo generates there.
 *   MODUS_LANDLORD_ID        — the landlord UUID for this single-landlord deployment.
 *                              Set via: supabase secrets set MODUS_LANDLORD_ID=<uuid>
 *   SHOWMOJO_API_KEY         — the ShowMojo API key (never stored client-side).
 *   SUPABASE_URL             — injected automatically
 *   SUPABASE_SERVICE_ROLE_KEY — injected automatically (bypasses RLS for the upsert)
 *
 * JWT VERIFICATION IS DISABLED for this function.
 * ShowMojo sends unauthenticated POST requests — there is no Supabase JWT.
 * Instead we verify the HMAC-SHA256 signature on every request.
 * To disable JWT verification, set verify_jwt = false in supabase/config.toml
 * under [functions.showmojo-webhook], or deploy with --no-verify-jwt.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CLOCK_SKEW_SECONDS = 300; // reject timestamps older than 5 minutes

type LeasingStage =
  | "vacancy"
  | "inquiry"
  | "showing_scheduled"
  | "showing_completed"
  | "application_received"
  | "screening"
  | "approved"
  | "lease_sent"
  | "move_in";

/** Map ShowMojo event.action → leasing_pipeline stage */
function actionToStage(action: string): LeasingStage | null {
  switch (action) {
    case "lead_created":
    case "inquired":
      return "inquiry";
    case "create": // showing created
    case "confirm":
      return "showing_scheduled";
    case "lockbox_showing_started":
    case "showing_feedback":
      return "showing_completed";
    case "screening_requested":
    case "screening_request_email_sent":
      return "screening";
    case "applicant_transitioned_to_resident":
      return "approved";
    default:
      return null;
  }
}

async function verifySignature(
  secret: string,
  timestamp: string,
  body: string,
  signature: string
): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  // Signing payload: "<timestamp>.<raw body>" — per ShowMojo docs
  const data = enc.encode(`${timestamp}.${body}`);
  const sigBuf = await crypto.subtle.sign("HMAC", key, data);
  const computed = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // Constant-time comparison to prevent timing attacks
  if (computed.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const secret = Deno.env.get("SHOWMOJO_WEBHOOK_SECRET");
  if (!secret) {
    console.error("SHOWMOJO_WEBHOOK_SECRET not set");
    return new Response("Server misconfiguration", { status: 500 });
  }

  // Single-landlord pilot: landlord_id always comes from the MODUS_LANDLORD_ID secret.
  const landlordId = Deno.env.get("MODUS_LANDLORD_ID") ?? null;
  if (!landlordId) {
    console.error("MODUS_LANDLORD_ID not set");
    return new Response("Server misconfiguration", { status: 500 });
  }

  const timestamp = req.headers.get("X-ShowMojo-Timestamp") ?? "";
  const signature = req.headers.get("X-ShowMojo-Signature") ?? "";

  // Replay-attack guard: reject timestamps older than 5 minutes
  const now = Math.floor(Date.now() / 1000);
  if (!timestamp || Math.abs(now - parseInt(timestamp, 10)) > CLOCK_SKEW_SECONDS) {
    return new Response("Timestamp out of range", { status: 400 });
  }

  const rawBody = await req.text();

  const valid = await verifySignature(secret, timestamp, rawBody, signature);
  if (!valid) {
    return new Response("Signature mismatch", { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const event = payload.event as Record<string, unknown> | undefined;
  if (!event) {
    return new Response("OK", { status: 200 }); // unknown shape; ack and discard
  }

  const eventTimestamp = event.timestamp
    ? new Date(event.timestamp as string).toISOString()
    : new Date(now * 1000).toISOString();

  const action = (event.action as string) ?? "";
  const stage = actionToStage(action);

  // Extract lead data (ShowMojo payload structure)
  const lead = (event.lead as Record<string, unknown>) ?? event;
  const showing = (event.showing as Record<string, unknown>) ?? {};

  const showmojoLeadId = String(lead.id ?? event.lead_id ?? "").trim() || null;
  const prospectName = String(lead.name ?? lead.prospect_name ?? "Unknown Prospect").trim();
  const email = String(lead.email ?? "").trim() || null;
  const phone = String(lead.phone ?? "").trim() || null;
  const showingAt = showing.scheduled_at
    ? new Date(showing.scheduled_at as string).toISOString()
    : null;

  // Extract listing id for unit mapping
  const showmojoListingId = String(
    (event.listing as Record<string, unknown>)?.id ?? lead.listing_id ?? ""
  ).trim() || null;

  if (!showmojoLeadId) {
    console.warn("showmojo-webhook: event has no lead id", action);
    return new Response("OK", { status: 200 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // Resolve unit_id from showmojo_listing_id if present.
  let unitId: string | null = null;
  let needsReview = false;

  if (showmojoListingId) {
    const { data: unitRow } = await supabase
      .from("units")
      .select("id")
      .eq("showmojo_listing_id", showmojoListingId)
      .maybeSingle();

    if (unitRow) {
      unitId = unitRow.id;
    } else {
      // Listing not mapped to any unit — flag for manual review.
      needsReview = true;
      console.warn(
        `showmojo-webhook: no unit matched for listing ${showmojoListingId}, flagging needs_review`
      );
    }
  } else {
    needsReview = true;
  }

  // Build the upsert row. landlord_id always comes from MODUS_LANDLORD_ID.
  const upsertRow: Record<string, unknown> = {
    showmojo_lead_id: showmojoLeadId,
    prospect_name: prospectName,
    landlord_id: landlordId,
    ...(email && { email }),
    ...(phone && { phone }),
    ...(unitId && { unit_id: unitId }),
    ...(needsReview && { needs_review: true }),
    ...(stage && { stage }),
    ...(showingAt && { showing_at: showingAt }),
    ...(stage === "application_received" || stage === "screening"
      ? { applied_at: new Date().toISOString() }
      : {}),
    ...(stage === "approved" ? { approved_at: new Date().toISOString() } : {}),
    // Record event timestamp for idempotency / out-of-order detection.
    last_event_at: eventTimestamp,
  };

  // Atomic upsert: ON CONFLICT (showmojo_lead_id) only updates when the incoming
  // event is newer than what we have stored (last_event_at guard).
  const { error } = await supabase.rpc("upsert_leasing_pipeline", {
    p_row: upsertRow,
  });

  if (error) {
    // Fall back to plain upsert if RPC not available (migration not yet applied).
    const { error: upsertErr } = await supabase
      .from("leasing_pipeline")
      .upsert(upsertRow, { onConflict: "showmojo_lead_id", ignoreDuplicates: false });

    if (upsertErr) {
      console.error("leasing_pipeline upsert error", upsertErr);
      return new Response("Database error", { status: 500 });
    }
  }

  return new Response("OK", { status: 200 });
});
