/**
 * ShowMojo → Modus webhook receiver.
 *
 * Validates the HMAC-SHA256 signature ShowMojo attaches to every request,
 * then upserts the lead/showing payload into the leasing_pipeline table.
 *
 * Required secrets (set in Supabase Dashboard → Edge Functions → Secrets):
 *   SHOWMOJO_WEBHOOK_SECRET  — the signing secret configured in ShowMojo's export settings
 *   SUPABASE_URL             — injected automatically
 *   SUPABASE_SERVICE_ROLE_KEY — injected automatically (bypasses RLS for the upsert)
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
  const data = enc.encode(`${timestamp}.${body}`);
  const sigBuf = await crypto.subtle.sign("HMAC", key, data);
  const computed = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return computed === signature;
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

  const timestamp = req.headers.get("X-ShowMojo-Timestamp") ?? "";
  const signature = req.headers.get("X-ShowMojo-Signature") ?? "";

  // Replay-attack guard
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

  const action = (event.action as string) ?? "";
  const stage = actionToStage(action);

  // Extract lead data (ShowMojo payload structure — fields may be nested)
  const lead = (event.lead as Record<string, unknown>) ?? event;
  const showing = (event.showing as Record<string, unknown>) ?? {};

  const showmojoLeadId = String(lead.id ?? event.lead_id ?? "").trim() || null;
  const prospectName = String(lead.name ?? lead.prospect_name ?? "Unknown Prospect").trim();
  const email = String(lead.email ?? "").trim() || null;
  const phone = String(lead.phone ?? "").trim() || null;
  const showingAt = showing.scheduled_at
    ? new Date(showing.scheduled_at as string).toISOString()
    : null;

  if (!showmojoLeadId) {
    // Can't deduplicate without a lead id; log and ack
    console.warn("showmojo-webhook: event has no lead id", action);
    return new Response("OK", { status: 200 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // Build the upsert row; stage only advances if the new action maps to a stage
  const upsertRow: Record<string, unknown> = {
    showmojo_lead_id: showmojoLeadId,
    prospect_name: prospectName,
    ...(email && { email }),
    ...(phone && { phone }),
    ...(stage && { stage }),
    ...(showingAt && { showing_at: showingAt }),
    ...(stage === "application_received" || stage === "screening"
      ? { applied_at: new Date().toISOString() }
      : {}),
    ...(stage === "approved" ? { approved_at: new Date().toISOString() } : {}),
  };

  const { error } = await supabase
    .from("leasing_pipeline")
    .upsert(upsertRow, { onConflict: "showmojo_lead_id", ignoreDuplicates: false });

  if (error) {
    console.error("leasing_pipeline upsert error", error);
    // Return 500 so ShowMojo retries
    return new Response("Database error", { status: 500 });
  }

  return new Response("OK", { status: 200 });
});
