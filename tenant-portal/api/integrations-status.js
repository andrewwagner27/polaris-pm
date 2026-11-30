// api/integrations-status.js
// LANDLORD ONLY: returns which third-party integrations are configured in this environment.
// "connected" means the required env vars are present and valid — not that a live API call succeeded.
// Never exposes key values.

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { requireCaller, isLandlord } from "./_lib/auth.js";
import { twilioConfigured } from "./_lib/sms.js";

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;
  if (req.method !== "GET") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const env = process.env;

  return res.status(200).json({
    twilio:     twilioConfigured(env),
    resend:     !!String(env.RESEND_API_KEY || "").trim(),
    stripe:     !!(env.STRIPE_SECRET_KEY && env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY),
    plaid:      !!(env.PLAID_CLIENT_ID && env.PLAID_SECRET),
    quickbooks: !!(env.QUICKBOOKS_CLIENT_ID && env.QUICKBOOKS_CLIENT_SECRET),
  });
}
