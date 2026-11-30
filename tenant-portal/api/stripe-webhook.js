import { rejectIfIsolated } from "./_lib/deployEnv.js";
import Stripe from "stripe";
import { supabaseAdmin as supabase } from "./_lib/auth.js";
import { sendEmail } from "./_lib/email.js";
import { escapeHtml } from "../src/lib/emailSafety.js";
import { applyStripePaymentEvent, stripeGetter, STRIPE_PAYMENT_EVENTS } from "../supabase/functions/_shared/stripe-events.js";
import { sendSms, sendTenantSms, normalizePhone, smsBody } from "./_lib/sms.js";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

export const config = { api: { bodyParser: false } };

async function getRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;   // Preview must not touch production data or payments (api/_lib/deployEnv.js)
  if (req.method !== "POST") return res.status(405).end();

  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.error("STRIPE_WEBHOOK_SECRET not set — rejecting webhook");
    return res.status(500).json({ error: "Webhook not configured" });
  }

  const rawBody = await getRawBody(req);
  const sig = req.headers["stripe-signature"];
  if (!sig) return res.status(400).json({ error: "Missing Stripe-Signature header" });

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Webhook signature error:", err.message);
    return res.status(400).json({ error: "Invalid signature" });
  }

  // Payments: succeeded (Stripe timestamp + fee), failed, refunds — shared with the Supabase Edge Function.
  let result = null;
  if (STRIPE_PAYMENT_EVENTS.includes(event.type)) {
    try {
      result = await applyStripePaymentEvent(event, { db: supabase, stripeGet: stripeGetter(process.env.STRIPE_SECRET_KEY) });
    } catch (err) {
      console.error("[stripe-webhook]", event.type, err.message);
      return res.status(500).json({ error: "Processing failed" });   // Stripe retries; handling is idempotent
    }
  }

  if (result?.action === "failed") {
    const { data: payment } = await supabase.from("payments")
      .select("tenant_id, amount_cents, tenants(name, email, phone)")
      .eq("stripe_payment_intent_id", result.paymentIntentId)
      .single();

    if (payment?.tenants?.email) {
      const firstName = (payment.tenants.name || "Resident").split(" ")[0];
      const dollars = ((payment.amount_cents || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
      await sendEmail({
        to: payment.tenants.email,
        subject: `Payment failed — $${dollars}`,
        html: `
          <div style="background:#0A0B0D;padding:32px 20px;font-family:'Helvetica Neue',sans-serif;">
            <div style="background:#111316;border:1px solid #252930;border-radius:12px;max-width:560px;margin:0 auto;overflow:hidden;">
              <div style="padding:24px 32px 20px;border-bottom:1px solid #252930;">
                <p style="margin:0;font-size:11px;font-weight:600;color:#5C6270;letter-spacing:0.16em;text-transform:uppercase;">MODUS PROPERTY MANAGEMENT</p>
                <h2 style="margin:8px 0 0;font-size:22px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif;">Payment Failed</h2>
              </div>
              <div style="padding:24px 32px;">
                <p style="color:#9095A0;font-size:14px;margin:0 0 20px;">Hi ${escapeHtml(firstName)}, your rent payment of <strong style="color:#EDEAE2;">$${dollars}</strong> could not be processed.</p>
                <p style="color:#9095A0;font-size:14px;margin:0 0 24px;">This can happen when a bank account has insufficient funds or is closed. Please log in and try again with another payment method, or contact your property manager.</p>
                <a href="https://getmodusam.com/pay" style="display:inline-block;padding:12px 24px;background:#7A5C2E;color:#C9A96E;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;">Try again →</a>
              </div>
              <div style="padding:16px 32px;border-top:1px solid #252930;">
                <p style="margin:0;font-size:11px;color:#5C6270;">Modus Property Management · Lakewood, OH</p>
              </div>
            </div>
          </div>
        `,
      });
      // SMS both parties on a failed payment.
      const env = process.env;
      const dollars2 = ((payment.amount_cents || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
      await Promise.all([
        sendSms({ body: smsBody([`[Modus] Payment FAILED — $${dollars2}`, payment.tenants.name || "Tenant", "Check the Financials tab."]), env }),
        sendTenantSms({ to: normalizePhone(payment.tenants.phone), body: smsBody([`[Modus] Your rent payment of $${dollars2} failed. Log in to retry: https://getmodusam.com/pay`]), env }),
      ]);
    }
  }

  if (result?.action === "paid") {
    // Get tenant info for receipt email
    const { data: payment } = await supabase.from("payments")
      .select("tenant_id, amount_cents, tenants(name, email)")
      .eq("stripe_payment_intent_id", result.paymentIntentId)
      .single();

    if (payment?.tenants?.email) {
      await sendEmail({
          to: payment.tenants.email,
          subject: `✓ Rent payment confirmed — $${((payment.amount_cents || 0) / 100).toLocaleString()}`,
          html: `
            <div style="background:#0A0B0D;padding:32px 20px;font-family:'Helvetica Neue',sans-serif;">
              <div style="background:#111316;border:1px solid #252930;border-radius:12px;max-width:560px;margin:0 auto;overflow:hidden;">
                <div style="padding:24px 32px 20px;border-bottom:1px solid #252930;">
                  <p style="margin:0;font-size:11px;font-weight:600;color:#5C6270;letter-spacing:0.16em;text-transform:uppercase;">MODUS PROPERTY MANAGEMENT</p>
                  <h2 style="margin:8px 0 0;font-size:22px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif;">Payment Confirmed</h2>
                </div>
                <div style="padding:24px 32px;">
                  <p style="color:#9095A0;font-size:14px;margin:0 0 20px;">Hi ${escapeHtml(payment.tenants.name)}, your rent payment has been received.</p>
                  <div style="background:#181C21;border-radius:8px;padding:16px;margin-bottom:24px;">
                    <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #252930;">
                      <span style="font-size:13px;color:#9095A0;">Amount</span>
                      <span style="font-size:13px;font-weight:600;color:#72B02A;">$${((payment.amount_cents || 0) / 100).toLocaleString()}</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;padding:8px 0;">
                      <span style="font-size:13px;color:#9095A0;">Date</span>
                      <span style="font-size:13px;color:#EDEAE2;">${new Date().toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"})}</span>
                    </div>
                  </div>
                  <a href="https://getmodusam.com/pay" style="display:inline-block;padding:12px 24px;background:#7A5C2E;color:#C9A96E;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;">View payment history →</a>
                </div>
                <div style="padding:16px 32px;border-top:1px solid #252930;">
                  <p style="margin:0;font-size:11px;color:#5C6270;">Modus Property Management · Columbus, OH</p>
                </div>
              </div>
            </div>
          `,
      });
    }
  }

  return res.status(200).json({ received: true });
}   