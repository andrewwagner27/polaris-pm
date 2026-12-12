// api/notify.js
// The only way the browser triggers maintenance and inspection emails.
//
// Request:  POST { event, ...ids }   Authorization: Bearer <Supabase session JWT>
//   Tenant (or landlord):  maintenance_created { ticket_id }
//                          tenant_comment      { ticket_id, comment_id }
//                          inspection_completed{ inspection_id }
//   Landlord only:         ticket_status       { ticket_id }
//                          landlord_comment    { ticket_id, comment_id }
//                          vendor_approved     { ticket_id, stage: "quote" | "work" }
//                          vendor_more_work    { ticket_id, comment_id }
//                          management_message  { message_id }
// The caller never supplies a recipient, subject or HTML: api/_lib/maintenanceNotify.js loads the
// record, checks ownership, builds an escaped server-side template and resolves the recipient.
// Response: 200 { status: "sent" | "failed" | "duplicate" | "skipped", ... }; 4xx for a bad or
// unauthorized request. A "failed" status is also recorded on the ticket for management to see.
// Same-origin only: no CORS headers are sent.

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { supabaseAdmin, requireCaller } from "./_lib/auth.js";
import { sendEmail } from "./_lib/email.js";
import { EVENTS as TICKET_EVENTS, NotifyError } from "./_lib/maintenanceNotify.js";
import { safetySweep } from "./_lib/safetySweep.js";
import { smsEscalate } from "./_lib/smsEscalate.js";
import { managementMessage } from "./_lib/messageNotify.js";

// safety_sweep (tenant or landlord): missed new-ticket alerts + unfinished tenant messages; a tenant only for their own record.
// sms_escalate (landlord only): sends a Twilio SMS to the landlord for an urgent maintenance ticket.
// management_message (landlord only): emails every household member about a message from management.
const EVENTS = Object.freeze({ ...TICKET_EVENTS, safety_sweep: safetySweep, sms_escalate: smsEscalate, management_message: managementMessage });

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;   // Preview must not touch production data or payments (api/_lib/deployEnv.js)
  if (req.method !== "POST") return res.status(405).end();
  const caller = await requireCaller(req, res);
  if (!caller) return;

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const run = typeof body.event === "string" && Object.prototype.hasOwnProperty.call(EVENTS, body.event) ? EVENTS[body.event] : null;
  if (!run) return res.status(400).json({ error: "Unknown event" });

  try {
    const result = await run({ db: supabaseAdmin, send: sendEmail, env: process.env, caller, body });
    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof NotifyError) return res.status(err.status).json(err.body ?? { error: err.message });
    console.error("[notify] error:", err?.message || err);
    return res.status(500).json({ error: "Notification failed" });
  }
}
