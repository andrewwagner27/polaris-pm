// api/_lib/ownerAlert.js
// Queues a text to the owner for an emergency or unpaid rent (modus_owner_alert). Tickets, messages and replies are queued by the database. The text has no names or details;
// the e-mail does. The same event is queued once. Never throws: an alert problem must not stop the request.
export async function ownerAlert({ db, kind, event, tenantId }) {
  if (!tenantId) return false;
  try {
    const { error } = await db.rpc("modus_owner_alert", { p_kind: kind, p_event: event, p_tenant: tenantId });
    if (error) console.error("[owner-alert]", kind, error.message);
    return !error;
  } catch (e) { console.error("[owner-alert]", kind, e?.message || e); return false; }
}
