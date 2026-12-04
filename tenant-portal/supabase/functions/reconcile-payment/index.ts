// Admin-only edge function to reconcile a payment's status against authoritative Stripe state.
// Idempotent: calling it multiple times is safe. Never modifies Stripe; only updates local DB.
// Requires Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY> (service role only, no user JWT).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { applyStripePaymentEvent, stripeGetter } from "../_shared/stripe-events.js";

serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  // Service-role auth only — this function modifies financial records.
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) return new Response("Service role key not configured", { status: 500 });

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ") || authHeader.slice(7) !== serviceRoleKey) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: { payment_intent_id?: string };
  try { body = await req.json(); } catch { return new Response("Invalid JSON", { status: 400 }); }

  const piId = body?.payment_intent_id;
  if (!piId || typeof piId !== "string" || !piId.startsWith("pi_")) {
    return new Response("payment_intent_id required (must start with pi_)", { status: 400 });
  }

  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) return new Response("STRIPE_SECRET_KEY not set", { status: 500 });

  const stripeGet = stripeGetter(stripeKey);
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    serviceRoleKey,
  );

  // 1. Fetch current DB state.
  const { data: payment, error: dbErr } = await supabase
    .from("payments")
    .select("id, status, amount_cents, tenant_id, stripe_payment_intent_id")
    .eq("stripe_payment_intent_id", piId)
    .maybeSingle();

  if (dbErr) return new Response(JSON.stringify({ error: dbErr.message }), { status: 500 });
  if (!payment) return new Response(JSON.stringify({ error: "No payment row found for this PI", payment_intent_id: piId }), { status: 404 });

  const dbStatus = payment.status;

  // 2. Fetch authoritative Stripe state.
  let pi: Record<string, unknown>;
  try {
    pi = await stripeGet(`payment_intents/${encodeURIComponent(piId)}`);
  } catch (err) {
    return new Response(JSON.stringify({ error: `Stripe fetch failed: ${(err as Error).message}` }), { status: 502 });
  }

  const stripeStatus = pi.status as string;

  // 3. Map Stripe PI status to local event and apply via stripe-events logic (same path as webhook).
  // This ensures the reconciliation is identical to what the webhook would have done.
  let syntheticEventType: string | null = null;
  if (stripeStatus === "succeeded") syntheticEventType = "payment_intent.succeeded";
  else if (stripeStatus === "requires_payment_method" || stripeStatus === "canceled") syntheticEventType = "payment_intent.payment_failed";

  if (!syntheticEventType) {
    return new Response(JSON.stringify({
      message: "No reconciliation needed",
      stripe_status: stripeStatus,
      db_status: dbStatus,
      payment_intent_id: piId,
    }), { status: 200 });
  }

  if (dbStatus !== "pending") {
    return new Response(JSON.stringify({
      message: "Payment already reconciled",
      stripe_status: stripeStatus,
      db_status: dbStatus,
      payment_intent_id: piId,
    }), { status: 200 });
  }

  // Synthesize the event that the webhook would have delivered.
  const syntheticEvent = {
    type: syntheticEventType,
    id: `reconcile_${piId}_${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    livemode: pi.livemode,
    data: { object: pi },
  };

  let result: Record<string, unknown>;
  try {
    result = await applyStripePaymentEvent(syntheticEvent, { db: supabase, stripeGet }) as Record<string, unknown>;
  } catch (err) {
    console.error("[reconcile-payment] applyStripePaymentEvent failed:", (err as Error).message);
    return new Response(JSON.stringify({ error: `DB update failed: ${(err as Error).message}` }), { status: 500 });
  }

  console.log(`[reconcile-payment] pi=${piId} stripe=${stripeStatus} db_before=${dbStatus} action=${result.action}`);

  return new Response(JSON.stringify({
    reconciled: true,
    payment_intent_id: piId,
    stripe_status: stripeStatus,
    db_status_before: dbStatus,
    action: result.action,
    result,
  }), { headers: { "Content-Type": "application/json" } });
});
