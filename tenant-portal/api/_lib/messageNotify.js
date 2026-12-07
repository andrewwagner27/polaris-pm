// api/_lib/messageNotify.js
// Email the household when management sends a message in the lease conversation.
//
// Event management_message { message_id } (landlord only, raised by the landlord inbox right after it stores the
// message). Everything else comes from the database:
//   - the message must exist, be sent by the caller, and be a management message (not the AI, not a tenant);
//   - recipients: every active member of the message's lease with a portal account and a valid email
//     (api/_lib/householdRecipients.js); a message with no lease (before STAGED_20261208000000_lease_households,
//     or a tenant on no lease) goes to the tenant it was filed under, as a private thread would;
//   - one email per person, idempotency key management-message:<message id>:<tenant id>, so a retry or a second
//     request for the same message never sends anyone a second copy.
// Returns { status, recipients, sent, duplicate, failed, unconfirmed } like the maintenance events. Never throws
// except NotifyError for bad or unauthorized requests. No SMS.
import { NotifyError, requireUuid, deliver } from "./maintenanceNotify.js";
import { householdRecipients } from "./householdRecipients.js";
import * as T from "./notificationTemplates.js";

export async function managementMessage({ db, send, caller, body, retryDelayMs }) {
  if (caller?.role !== "landlord") throw new NotifyError(403, "Landlord access required");
  const id = requireUuid(body?.message_id, "message_id");
  const { data: m, error } = await db.from("messages")
    .select("*, tenants(id, name, email, user_id, archived, units(unit_number, properties(name)))").eq("id", id).maybeSingle();
  if (error) throw new NotifyError(500, "Could not load the message");
  if (!m) throw new NotifyError(404, "Message not found");
  if (!m.sender_id || m.sender_id !== caller?.user?.id || m.agent_name) throw new NotifyError(403, "Not your message");
  const anchor = m.tenants ? { id: m.tenants.id, name: m.tenants.name, email: m.tenants.email, user_id: m.tenants.user_id, archived: m.tenants.archived } : null;
  const { recipients } = m.lease_id
    ? await householdRecipients(db, { leaseId: m.lease_id })
    : await householdRecipients(db, { anchor: anchor?.user_id ? anchor : null });
  if (!recipients.length) return { status: "skipped", reason: "no household member with a portal account and a valid email", recipients: 0 };
  const results = [];
  for (const r of recipients) {
    results.push(await deliver({ db, send, ticketId: null, to: [r.email], key: `management-message:${m.id}:${r.tenantId}`, label: "management message", retryDelayMs,
      email: T.managementMessageEmail({ tenantName: r.name, messageBody: m.body,
        propertyName: m.tenants?.units?.properties?.name || null, unitNumber: m.tenants?.units?.unit_number || null }) }));
  }
  const by = (s) => results.filter((x) => x.status === s).length;
  const status = by("failed") ? "failed" : by("unconfirmed") ? "unconfirmed" : by("sent") ? "sent" : "duplicate";
  return { status, recipients: results.length, sent: by("sent"), duplicate: by("duplicate"), failed: by("failed"), unconfirmed: by("unconfirmed") };
}
