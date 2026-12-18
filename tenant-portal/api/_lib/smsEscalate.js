// api/_lib/smsEscalate.js
// SMS escalation event handler for /api/notify (event: "sms_escalate").
// Sends a Twilio SMS to the landlord when a maintenance ticket requires urgent attention.
// Only landlords may request escalation; tenants receive a 403.
// If Twilio credentials are not configured, responds 409 { status: "disabled" }.

import { isLandlord } from "./auth.js";
import { NotifyError } from "./maintenanceNotify.js";

export async function smsEscalate({ db, env, caller, body }) {
  if (!isLandlord(caller)) throw new NotifyError(403, "Landlord access required");
  if (env.MODUS_ALERT_MODE) throw new NotifyError(409, "Alerts are managed by the notification queue");

  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken  = env.TWILIO_AUTH_TOKEN;
  const from       = env.TWILIO_FROM_NUMBER;
  const to         = env.LANDLORD_SMS_NUMBER;

  // Check config before touching the database — "disabled" is consistent regardless of ticket validity.
  if (!accountSid || !authToken || !from || !to) {
    throw new NotifyError(409, "SMS is not configured for this deployment", { status: "disabled", error: "SMS is not configured for this deployment" });
  }

  const { ticket_id, message } = body || {};
  if (!ticket_id || typeof ticket_id !== "string") throw new NotifyError(400, "ticket_id is required");

  const { data: ticket, error: ticketErr } = await db
    .from("maintenance_requests")
    .select("id, tenants(id, units(property_id))")
    .eq("id", ticket_id)
    .maybeSingle();

  if (ticketErr || !ticket) throw new NotifyError(404, "Ticket not found");

  const smsBody = message
    ? String(message).trim().slice(0, 160)
    : `Modus: Urgent maintenance ticket #${ticket_id.slice(0, 8)} requires your attention.`;

  const encoded = new URLSearchParams({ To: to, From: from, Body: smsBody });
  const smsRes = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: encoded.toString(),
    }
  );

  if (!smsRes.ok) {
    const err = await smsRes.text();
    console.error("[sms-escalate] Twilio error:", err);
    throw new NotifyError(502, "SMS delivery failed");
  }

  return { status: "sent" };
}
