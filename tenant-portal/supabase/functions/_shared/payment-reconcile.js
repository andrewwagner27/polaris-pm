// Settles a payment slot whose outcome Modus doesn't know, using Stripe's own records (F-01, F-02).
// Plain JS with injected dependencies: the payment endpoint (Deno), the daily job and the owner's "Check with Stripe"
// button (Node) and the tests run the same code.
//
// A slot is a payment_idempotency_tokens row. It is only ever freed when Stripe shows that no debit exists:
//   recorded     Stripe has the payment; Modus now has it too and the slot is closed
//   no_debit     Stripe finished without a debit, or has no trace of it after its retry window; the slot is free again
//   unresolved   not certain either way; the slot stays closed and nobody in that home can start another debit
//
// Reads Stripe only, except stripeCancel, which cancels a payment that is waiting for the tenant and was never debited.

import { applyStripePaymentEvent, recordIntent } from "./stripe-events.js";

const HOUR = 3600e3;
// Stripe forgets an Idempotency-Key after 24 hours. Before that, a delayed request could still create the payment.
export const NO_TRACE_MS = 25 * HOUR;
// Longer than an Edge Function can run: a slot never marked as sent by then was never sent.
export const NEVER_SENT_MS = 15 * 60e3;
// Statuses in which money is not moving and never will without someone confirming the payment again.
const WAITING = new Set(["requires_action", "requires_confirmation", "requires_payment_method", "requires_capture"]);

const contextPart = (slot, i) => String(slot.context || "").split(":")[i] || null;
export const slotAmount = (slot) => Number(slot.amount_cents ?? contextPart(slot, 2)) || null;
const slotMethod = (slot) => slot.payment_method_id || contextPart(slot, 1);

async function customerOf(slot, db) {
  if (slot.customer_id) return slot.customer_id;
  const { data, error } = await db.from("tenant_payment_methods").select("stripe_customer_id")
    .eq("tenant_id", slot.tenant_id).eq("stripe_payment_method_id", slotMethod(slot)).limit(1);
  if (error) throw new Error(`bank lookup failed: ${error.message}`);
  return data?.[0]?.stripe_customer_id || null;
}

// Every Stripe payment of this customer since the slot opened. Throws unless the list is complete.
async function intentsSince(customer, since, stripeGet) {
  const all = [];
  let after = "";
  for (let page = 0; page < 10; page++) {
    const r = await stripeGet(`payment_intents?customer=${encodeURIComponent(customer)}&created[gte]=${since}&limit=100${after}`);
    if (!Array.isArray(r?.data)) throw new Error("unusable payment list");
    all.push(...r.data);
    if (!r.has_more) return all;
    after = `&starting_after=${encodeURIComponent(r.data.at(-1).id)}`;
  }
  throw new Error("payment list too long");
}

async function findIntent(slot, { db, stripeGet }) {
  if (slot.stripe_payment_intent_id) return { pi: await stripeGet(`payment_intents/${encodeURIComponent(slot.stripe_payment_intent_id)}`) };
  const customer = await customerOf(slot, db);
  if (!customer) throw new Error("no Stripe customer for this payment");
  const list = await intentsSince(customer, Math.floor(new Date(slot.created_at).getTime() / 1000) - 300, stripeGet);
  const own = list.filter((p) => p.metadata?.payment_token === slot.id);
  if (own.length) return own.length === 1 ? { pi: own[0] } : { ambiguous: "more than one Stripe payment carries this reference" };
  // Sent by the version before payment references: same person, amount and bank, and not in Modus yet.
  const like = list.filter((p) => !p.metadata?.payment_token && p.metadata?.tenant_id === slot.tenant_id && p.status !== "canceled"
    && p.amount === slotAmount(slot) && (typeof p.payment_method === "string" ? p.payment_method : p.payment_method?.id) === slotMethod(slot));
  if (!like.length) return {};
  const { data, error } = await db.from("payments").select("stripe_payment_intent_id").in("stripe_payment_intent_id", like.map((p) => p.id));
  if (error) throw new Error(`payments read failed: ${error.message}`);
  const known = new Set((data || []).map((r) => r.stripe_payment_intent_id));
  const missing = like.filter((p) => !known.has(p.id));
  if (missing.length > 1) return { ambiguous: "more than one Stripe payment could be this one" };
  return missing.length ? { pi: missing[0] } : {};
}

async function close(slot, fields, db) {
  const { data, error } = await db.from("payment_idempotency_tokens")
    .update({ ...fields, resolved_at: new Date().toISOString() }).eq("id", slot.id).eq("status", "pending").select("id");
  if (error) throw new Error(`slot update failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0;   // false: someone else settled it first
}

export async function settleSubmission(slot, { db, stripeGet, stripeCancel = null, now = Date.now(), log = console }) {
  const unresolved = (reason) => ({ state: "unresolved", reason, amount_cents: slotAmount(slot), payment_intent_id: slot.stripe_payment_intent_id || null });
  try {
    const age = now - new Date(slot.created_at).getTime();
    let { pi, ambiguous } = await findIntent(slot, { db, stripeGet });
    if (ambiguous) return unresolved(ambiguous);

    if (pi && WAITING.has(pi.status)) {
      // Stripe lists a payment as waiting for a moment while it is still creating it. Cancelling then would undo a
      // payment its tenant is being told went through, so one is only cancelled when no request can still be running, or
      // when Stripe's own answer is already on the slot.
      const lastTouched = Math.max((pi.created || 0) * 1000, new Date(slot.sent_at || slot.created_at).getTime());
      if (!slot.stripe_payment_intent_id && now - lastTouched < NEVER_SENT_MS) return { ...unresolved("Stripe is still working on it"), payment_intent_id: pi.id };
      if (stripeCancel) pi = await stripeCancel(pi.id);
    }
    if (pi && ["processing", "succeeded"].includes(pi.status)) {
      await recordIntent(pi, { db, leaseId: slot.lease_id });
      await close(slot, { status: "committed", stripe_payment_intent_id: pi.id, resolution: "found_in_stripe" }, db);
      if (pi.status === "succeeded") {
        await applyStripePaymentEvent({ id: `settle_${pi.id}`, type: "payment_intent.succeeded", created: Math.floor(now / 1000), data: { object: pi } }, { db, stripeGet, log });
      }
      return { state: "recorded", payment_intent_id: pi.id, status: pi.status, amount_cents: pi.amount };
    }
    if (pi && pi.status === "canceled") {
      await close(slot, { status: "failed", stripe_payment_intent_id: pi.id, resolution: "canceled_in_stripe" }, db);
      return { state: "no_debit", payment_intent_id: pi.id, reason: "canceled", amount_cents: pi.amount };
    }
    if (pi) return { ...unresolved(`Stripe says ${pi.status}`), payment_intent_id: pi.id };

    // Stripe has no trace of it. Only the new endpoint marks a slot as sent, so an old slot without the mark proves nothing.
    const neverSent = slot.submission_id && !slot.sent_at && age > NEVER_SENT_MS;
    if (neverSent || age > NO_TRACE_MS) {
      const freed = await close(slot, { status: "failed", resolution: neverSent ? "never_sent" : "no_trace_in_stripe" }, db);
      return freed ? { state: "no_debit", reason: neverSent ? "never sent" : "no trace in Stripe", amount_cents: slotAmount(slot) } : unresolved("changed while checking");
    }
    return unresolved("Stripe has no trace of it yet");
  } catch (err) {
    log.error("[payment-reconcile]", slot.id, err?.message || err);
    return unresolved("Stripe or the database could not be read");
  }
}

// The fixed notice to management. No tenant name or bank detail; the Money page has them.
export function unconfirmedNotice(slot, reason = "") {
  const dollars = ((slotAmount(slot) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const lines = [
    `Modus could not confirm a ${dollars} rent payment, so it can't tell yet whether the tenant's bank was debited.`,
    "Online payment is paused for that home until this is settled, so nobody can be debited twice.",
    "Modus checks again every morning. To settle it now, open the Money page and press Check with Stripe.",
  ];
  const link = "https://www.getmodusam.com/landlord/financials";
  return {
    subject: `Action needed: a ${dollars} rent payment is unconfirmed`,
    text: [...lines, "", link, "", `Reference: ${slot.id}${reason ? ` (${reason})` : ""}`].join("\n"),
    html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:540px;font-size:15px;line-height:1.6;color:#18181B">${lines.map((l) => `<p>${l}</p>`).join("")}<p><a href="${link}">Open the Money page</a></p><p style="font-size:12px;color:#52525B">Reference: ${String(slot.id).replace(/[^\w:-]/g, "")}</p></div>`,
  };
}
