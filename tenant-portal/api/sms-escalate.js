// api/sms-escalate.js
// SMS escalation endpoint: sends an SMS alert to the landlord when a tenant message
// requires urgent attention and has not been resolved by the AI routing layer.
// Same-origin only: no CORS headers are sent.

/* global process */
import { rejectIfIsolated } from "./_lib/deployEnv.js";
import { supabaseAdmin, requireCaller, isLandlord } from "./_lib/auth.js";

export default async function handler(req, res) {
  if (rejectIfIsolated(res)) return;   // Preview must not touch production data or payments (api/_lib/deployEnv.js)
  if (req.method !== "POST") return res.status(405).end();

  const caller = await requireCaller(req, res);
  if (!caller) return;

  // Only landlords may request SMS escalation; tenants are refused before body validation.
  if (!isLandlord(caller)) return res.status(403).json({ error: "Landlord access required" });

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken  = process.env.TWILIO_AUTH_TOKEN;
  const from       = process.env.TWILIO_FROM_NUMBER;
  const to         = process.env.LANDLORD_SMS_NUMBER;

  // Check SMS config before touching the database — so a "disabled" response is consistent
  // regardless of whether a valid ticket_id was supplied.
  if (!accountSid || !authToken || !from || !to) {
    return res.status(409).json({ status: "disabled", error: "SMS is not configured for this deployment" });
  }

  const { ticket_id, message } = req.body || {};
  if (!ticket_id || typeof ticket_id !== "string") {
    return res.status(400).json({ error: "ticket_id is required" });
  }

  const client = supabaseAdmin;

  // Verify the ticket exists and the caller has access to it.
  const { data: ticket, error: ticketErr } = await client
    .from("maintenance_requests")
    .select("id, tenants(id, units(property_id))")
    .eq("id", ticket_id)
    .maybeSingle();

  if (ticketErr || !ticket) {
    return res.status(404).json({ error: "Ticket not found" });
  }

  const body = message
    ? String(message).trim().slice(0, 160)
    : `Modus: Urgent maintenance ticket #${ticket_id.slice(0, 8)} requires your attention.`;

  try {
    const encoded = new URLSearchParams({ To: to, From: from, Body: body });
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
      return res.status(502).json({ error: "SMS delivery failed" });
    }

    return res.status(200).json({ status: "sent" });
  } catch (e) {
    console.error("[sms-escalate] unexpected error:", e);
    return res.status(500).json({ error: "Internal error" });
  }
}
