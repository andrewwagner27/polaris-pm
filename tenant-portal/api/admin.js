// api/admin.js
// Consolidated admin handler: routes dispatch-vendor, integrations-status, send-email.
// Replaces the three individual admin-only handler files.
//
// Routing (via vercel.json rewrite):
//   POST /api/dispatch-vendor      → ?_route=dispatch-vendor
//   GET  /api/integrations-status  → ?_route=integrations-status
//   POST /api/send-email           → ?_route=send-email
//
// All routes require a valid landlord session.

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { requireCaller, isLandlord } from "./_lib/auth.js";
import { dispatchVendor } from "./_lib/dispatchVendor.js";
import { twilioConfigured } from "./_lib/sms.js";
import { sendEmail, normalizeRecipients } from "./_lib/email.js";
import { parseEmailList } from "../src/lib/emailSafety.js";

const MAX_RECIPIENTS = 10;
const MAX_HTML = 200_000;

// ── dispatch-vendor ───────────────────────────────────────────────────────

async function handleDispatchVendor(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const { ticket_id, description, unit, property } = req.body || {};
  if (!ticket_id) return res.status(400).json({ error: "ticket_id required" });

  try {
    const result = await dispatchVendor({ ticket_id, description, unit, property });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error("dispatch-vendor error:", err.message);
    return res.status(500).json({ error: err.message });
  }
}

// ── integrations-status ───────────────────────────────────────────────────

async function handleIntegrationsStatus(req, res) {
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

// ── send-email ────────────────────────────────────────────────────────────

async function handleSendEmail(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const { to, subject, html } = req.body || {};
  const { valid, invalid } = parseEmailList(normalizeRecipients(to));

  if (!valid.length || invalid.length || typeof subject !== "string" || !subject.trim() || typeof html !== "string" || !html) {
    return res.status(400).json({ error: "A valid recipient, subject and html are required" });
  }
  if (valid.length > MAX_RECIPIENTS || html.length > MAX_HTML) return res.status(413).json({ error: "Email too large" });

  const { ok, status, data, error } = await sendEmail({ to: valid, subject, html });

  if (!ok) {
    console.error("[send-email] failed:", error);
    return res.status(status && status >= 400 ? status : 502).json({ error: error || "Email failed" });
  }

  return res.status(200).json({ success: true, id: data?.id ?? null });
}

// ── main router ───────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;

  const route = req.query?._route;
  if (route === "dispatch-vendor")     return handleDispatchVendor(req, res);
  if (route === "integrations-status") return handleIntegrationsStatus(req, res);
  if (route === "send-email")          return handleSendEmail(req, res);
  return res.status(404).json({ error: "Unknown admin route" });
}

// Named re-exports for tests that import the original file paths
export { handleSendEmail as sendEmailHandler, handleDispatchVendor as dispatchVendorHandler, handleIntegrationsStatus as integrationsStatusHandler };
