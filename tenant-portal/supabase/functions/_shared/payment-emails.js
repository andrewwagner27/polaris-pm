// Tenant e-mails about an online rent payment, shared by both Stripe webhook handlers (Supabase and Vercel) so the
// tenant gets the same message whichever one Stripe calls. Plain JS, no dependencies.
import { PLATFORM_CODES } from "./payment-problems.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (cents) => `$${((Number(cents) || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const COPY = {
  paid: { subject: (a) => `Payment confirmed: ${a}`, title: "Payment confirmed", button: "View payment history",
    body: (a) => [`Your payment of ${a} has been received. Thank you.`] },
  failed: { subject: (a) => `Your payment of ${a} did not go through`, title: "Payment did not go through", button: "Pay rent",
    body: (a) => [`Your bank did not complete your payment of ${a}, so it is still due.`,
      "This can happen when the account has too little money, is closed, or can't accept bank debits. Check the account, then pay again in Modus or message your property manager."] },
};

COPY.notUs = { ...COPY.failed, body: (a) => [`Your payment of ${a} was not completed because of a problem on our side, not with your bank. The money was not collected, so the rent is still due.`,
  "Your property manager can see this. Please message them in Modus before you pay again."] };

export function paymentEmail(kind, { name, amountCents }) {
  const c = COPY[kind], amount = usd(amountCents), first = String(name || "").trim().split(/\s+/)[0] || "there";
  const lines = [`Hi ${first},`, ...c.body(amount)], url = "https://www.getmodusam.com/pay";
  return {
    subject: c.subject(amount),
    text: [...lines, "", `${c.button}: ${url}`, "", "Modus Property Management"].join("\n"),
    html: `<div style="background:#F5F3EE;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#18181B"><div style="background:#fff;border:1px solid #EAE6DE;border-radius:12px;max-width:520px;margin:0 auto;padding:28px"><h2 style="margin:0 0 16px;font-size:20px">${c.title}</h2>${lines.map((l) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6">${esc(l)}</p>`).join("")}<p style="margin:22px 0 0"><a href="${url}" style="display:inline-block;padding:12px 22px;background:#18181B;color:#fff;border-radius:8px;text-decoration:none;font-size:14px">${c.button}</a></p><p style="margin:24px 0 0;font-size:12px;color:#52525B">Modus Property Management</p></div></div>`,
  };
}

// result: what applyStripePaymentEvent returned. Returns null when there is nothing to tell the tenant.
export async function paymentNotice(result, db) {
  const kind = result?.action === "paid" ? "paid" : result?.action === "failed" ? "failed" : null;
  if (!kind || !result.paymentIntentId) return null;
  const { data: p, error } = await db.from("payments").select("amount_cents, failure_reason, tenants(name, email)").eq("stripe_payment_intent_id", result.paymentIntentId).maybeSingle();
  if (error) throw new Error(`payment lookup failed: ${error.message}`);
  if (!p?.tenants?.email) return null;
  return { to: p.tenants.email, idempotencyKey: `payment-${kind}/${result.paymentIntentId}`, ...paymentEmail(kind === "failed" && PLATFORM_CODES.has(p.failure_reason) ? "notUs" : kind, { name: p.tenants.name, amountCents: p.amount_cents }) };
}

// For the Supabase handler (the Vercel one uses api/_lib/email.js). Up to 3 tries with one Idempotency-Key, so a
// repeat can't reach the tenant twice. Throws when the e-mail was not accepted.
export async function sendPaymentNotice({ to, subject, html, text, idempotencyKey }, { apiKey, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!apiKey) throw new Error("RESEND_API_KEY not set");
  let problem = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(attempt * 500);
    try {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ from: "Modus Property Management <notifications@getmodusam.com>", to: [to], subject, html, text }),
      });
      if (res.ok) return;
      problem = `HTTP ${res.status}`;
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) { problem = err.message; }
  }
  throw new Error(problem);
}
