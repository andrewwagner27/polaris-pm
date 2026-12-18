import { rejectIfIsolated } from "./_lib/deployEnv.js";
import Stripe from "stripe";
import { supabaseAdmin as supabase } from "./_lib/auth.js";
import { sendEmailReliably } from "./_lib/email.js";
import { paymentNotice } from "../supabase/functions/_shared/payment-emails.js";
import { applyStripePaymentEvent, stripeGetter, STRIPE_PAYMENT_EVENTS } from "../supabase/functions/_shared/stripe-events.js";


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

  // The payment is already recorded; an e-mail problem is logged and never makes Stripe repeat the event.
  try {
    const notice = await paymentNotice(result, supabase);
    if (notice) {
      const sent = await sendEmailReliably(notice);
      if (!sent.ok) console.error("[stripe-webhook] tenant e-mail not confirmed:", sent.result, sent.error);
    }
  } catch (err) { console.error("[stripe-webhook] tenant e-mail failed:", err.message); }

  return res.status(200).json({ received: true });
}
