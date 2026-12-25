// api/_lib/paymentReconcile.js
// Payments whose outcome Modus doesn't know (F-02). The morning job checks each one with Stripe and tells management
// about any that are still open; the owner can also check one, or release it by hand, from the Money page.
// Reads Stripe. Never creates a debit, a refund or a transfer.

import { settleSubmission, unconfirmedNotice, slotAmount } from "../../supabase/functions/_shared/payment-reconcile.js";
import { stripeGetter } from "../../supabase/functions/_shared/stripe-events.js";
import { escapeHtml } from "../../src/lib/emailSafety.js";

const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export function stripeReconcileDeps(secretKey, fetchImpl = (...a) => fetch(...a)) {
  return {
    stripeGet: stripeGetter(secretKey, fetchImpl),
    stripeCancel: async (id) => {
      const r = await fetchImpl(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: { Authorization: `Bearer ${secretKey}` } });
      const j = await r.json();
      if (!r.ok || j?.error) throw new Error(j?.error?.message || `Stripe ${r.status}`);
      return j;
    },
  };
}

// Daily job. Never throws.
export async function reconcileOpenPayments({ db, send, to, secretKey, fetchImpl, now = Date.now() }) {
  const out = { open: 0, recorded: 0, freed: 0, unresolved: 0 };
  const day = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const mail = async (args, key) => {
    try {
      const r = await send({ to, ...args, idempotencyKey: key });
      if (!r?.ok) console.error("[payment-reconcile] management e-mail not sent:", r?.error || r?.result);
    } catch (e) { console.error("[payment-reconcile] management e-mail failed:", e?.message || e); }
  };
  try {
    const { data: pending, error } = await db.from("payment_idempotency_tokens").select("*").eq("status", "pending").order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    const data = pending.filter((slot) => now - new Date(slot.created_at).getTime() > 5 * 60e3);   // younger ones are still being paid
    out.open = data.length;
    const deps = data.length && secretKey ? stripeReconcileDeps(secretKey, fetchImpl) : null;
    for (const slot of data) {
      const r = deps ? await settleSubmission(slot, { db, ...deps, now }) : { state: "unresolved", reason: "Stripe is not configured here" };
      if (r.state === "unresolved") {
        out.unresolved++;
        await mail(unconfirmedNotice(slot, r.reason), `payment-unconfirmed/${slot.id}/${day}`);
        continue;
      }
      out[r.state === "recorded" ? "recorded" : "freed"]++;
      const line = r.state === "recorded"
        ? `The ${usd(r.amount_cents)} rent payment that was unconfirmed did go through. Modus has now recorded it.`
        : `The ${usd(r.amount_cents)} rent payment that was unconfirmed was never debited. The tenant can pay again.`;
      await mail({ subject: "Unconfirmed rent payment settled", text: `${line}\n\nReference: ${slot.id}`, html: `<p>${escapeHtml(line)}</p><p style="font-size:12px;color:#52525B">Reference: ${escapeHtml(slot.id)}</p>` }, `payment-settled/${slot.id}`);
    }
  } catch (e) {
    console.error("[payment-reconcile] failed:", e?.message || e);
    out.error = true;
    await mail({ subject: "Action needed: unconfirmed payments could not be checked", text: "Modus could not look for unconfirmed rent payments this morning. It will try again tomorrow.", html: "<p>Modus could not look for unconfirmed rent payments this morning. It will try again tomorrow.</p>" }, `payment-reconcile-failed/${day}`);
  }
  if (out.open || out.error) console.log("[payment-reconcile]", out);
  return out;
}

// A home is only released by hand once Stripe has been asked, shows nothing, and an hour has passed.
const RELEASE_AFTER_MS = 3600e3;

// Owner's buttons on the Money page. action: "check" | "release".
export async function reviewOpenPayment({ db, ownerId, token, action, note, secretKey, fetchImpl, now = Date.now() }) {
  const answer = (status, body) => ({ status, body });
  if (typeof token !== "string" || !["check", "release"].includes(action)) return answer(400, { error: "A payment and an action are required" });
  const { data: mine, error } = await db.rpc("payment_submissions_to_review", { p_owner: ownerId });
  if (error) return answer(503, { error: "Unconfirmed payments could not be loaded. Please try again." });
  if (!(mine || []).some((r) => r.token === token)) return answer(404, { error: "This payment is no longer waiting. Refresh the page." });
  if (!secretKey) return answer(503, { error: "Stripe is not configured here, so this payment can't be checked." });
  const { data: slot, error: slotError } = await db.from("payment_idempotency_tokens").select("*").eq("id", token).maybeSingle();
  if (slotError || !slot) return answer(503, { error: "This payment could not be read. Please try again." });

  const r = await settleSubmission(slot, { db, ...stripeReconcileDeps(secretKey, fetchImpl), now });
  if (r.state !== "unresolved") return answer(200, { state: r.state, amount_cents: r.amount_cents ?? slotAmount(slot) });
  const canRelease = r.reason === "Stripe has no trace of it yet" && now - new Date(slot.created_at).getTime() > RELEASE_AFTER_MS;
  if (action === "check") return answer(200, { state: "unresolved", reason: r.reason, can_release: canRelease });

  if (!canRelease) return answer(409, { error: `This can't be released: ${r.reason}.` });
  const why = String(note || "").trim();
  if (why.length < 10) return answer(400, { error: "Write a short reason (at least 10 characters)." });
  const { data: freed, error: freeError } = await db.from("payment_idempotency_tokens")
    .update({ status: "failed", resolution: "released_by_owner", resolution_note: why.slice(0, 500), resolved_by: ownerId, resolved_at: new Date(now).toISOString() })
    .eq("id", token).eq("status", "pending").select("id");
  if (freeError) return answer(503, { error: "This payment could not be released. Please try again." });
  return freed?.length ? answer(200, { state: "released" }) : answer(409, { error: "This payment was settled a moment ago. Refresh the page." });
}
