// api/_lib/maintenanceNotify.js
// Server-side notifications for maintenance tickets, vendor work and inspections.
//
// Callers name an EVENT and the ids involved — never recipients, subjects or HTML. Each event:
//   1. checks the caller may raise it (tenant owns the ticket/inspection; landlord for landlord events),
//   2. loads every value it shows from the database,
//   3. resolves the recipient here (management via recipients.js; tenant/vendor from their records),
//   4. sends with an idempotency key that includes a hash of the exact payload (email.payloadKey), so one
//      key is only ever used with one payload; transient failures are retried with the same key+payload,
//   5. records failures, unconfirmed sends and new-request notifications as an internal ticket note
//      (maintenance_comments, author_type "system", author "Modus notifications", visible_to_tenant
//      false, hidden from vendors), so problems are visible to management in the ticket thread.
// Trusted markers are only notes with author_type "system" and no author_id: tenants can't write those
// (WP1 insert policy requires author_type 'tenant' and author_id = auth.uid()). No migration needed.
// Every function returns { status, ... } and never throws except NotifyError for bad/unauthorized requests.
// "sent" means Resend returned an email id; "unconfirmed" means the outcome is unknown.

import { assessSeverity } from "./aiSafety.js";
import { contactsFromEnv, formatContacts } from "./emergencyContacts.js";
import { managementRecipients } from "./recipients.js";
import { isDrastic, propertyManagerEmails } from "./escalationAudience.js";
import { sendEmailReliably, payloadKey } from "./email.js";
import { sendEmergencySms, smsBody } from "./emergencySms.js";
import { sendSms, sendTenantSms, normalizePhone } from "./sms.js";
import { isValidEmail, APP_URL } from "../../src/lib/emailSafety.js";
import * as T from "./notificationTemplates.js";
import { ownerTopic, specialistFor } from "./ownerRouting.js";
import { householdRecipients, isHouseholdMember } from "./householdRecipients.js";

// Fire-and-forget landlord SMS; never throws, logs only real errors (not "disabled").
async function landlordSms(body, env) {
  const r = await sendSms({ body: smsBody([body]), env });
  if (!r.ok && r.reason !== "disabled" && r.reason !== "disabled_preview") console.error("[notify] landlord SMS failed:", r.reason, r.error || "");
}

// Fire-and-forget tenant SMS to a normalised phone from tenants.phone.
async function tenantSms(rawPhone, body, env) {
  const phone = normalizePhone(rawPhone);
  if (!phone) return;
  const r = await sendTenantSms({ to: phone, body: smsBody([body]), env });
  if (!r.ok && r.reason !== "disabled" && r.reason !== "disabled_preview" && r.reason !== "invalid_phone") console.error("[notify] tenant SMS failed:", r.reason, r.error || "");
}

export const NOTE_AUTHOR = "Modus notifications";
const CREATED_NOTE = "Management emailed about this new request";
const SMS_NOTE = "Emergency SMS";
// A tenant may raise the new-request alert only shortly after creating the ticket (the form calls it
// immediately); older tickets can't be used to re-trigger alerts or SMS. Landlords are not limited.
export const TENANT_ALERT_WINDOW_MS = 30 * 60 * 1000;

export class NotifyError extends Error { constructor(status, message, body) { super(message); this.status = status; this.body = body ?? null; } }

const isLandlord = (caller) => caller?.role === "landlord";
const uid = (caller) => caller?.user?.id || null;
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Malformed ids are the client's error (400), not a database failure (500).
export function requireUuid(value, name) {
  const v = str(value);
  if (!v) throw new NotifyError(400, `${name} is required`);
  if (!UUID_RE.test(v)) throw new NotifyError(400, `${name} is not a valid id`);
  return v;
}
// Notes only the service role can have written (see header).
const isTrustedNote = (c) => c?.author_type === "system" && c?.author_name === NOTE_AUTHOR && !c?.author_id;
export async function trustedNotes(db, ticketId) {
  const { data } = await db.from("maintenance_comments").select("id, body, author_type, author_name, author_id")
    .eq("request_id", ticketId).eq("author_type", "system").eq("author_name", NOTE_AUTHOR);
  return (data || []).filter(isTrustedNote);
}

async function loadTicket(db, ticketId) {
  ticketId = requireUuid(ticketId, "ticket_id");
  const { data, error } = await db.from("maintenance_requests")
    .select("*, tenants(id, name, email, phone, user_id), units(unit_number, property_id, properties(name, approval_threshold))")
    .eq("id", ticketId).maybeSingle();
  if (error) throw new NotifyError(500, "Could not load the ticket");
  if (!data) throw new NotifyError(404, "Ticket not found");
  return data;
}

const ticketView = (t) => ({
  id: t.id, title: t.title, description: t.description, category: t.category, priority: t.priority, status: t.status,
  tenantName: t.tenants?.name || null, propertyName: t.units?.properties?.name || null, unitNumber: t.units?.unit_number || null,
});

export async function note(db, ticketId, body) {
  try {
    const { error } = await db.from("maintenance_comments").insert({
      request_id: ticketId, body: String(body).slice(0, 1000), author_type: "system", author_name: NOTE_AUTHOR, visible_to_tenant: false,
    });
    if (error) console.error("[notify] could not record ticket note:", error.message || error);
  } catch (e) { console.error("[notify] could not record ticket note:", e?.message || e); }
}

// Who hears about a ticket (owner's rule, December 2026): the property's manager runs repairs, and the owner is
// emailed only for an emergency, an incident or injury, a legal threat, or a quote above the property's limit
// (only the owner can approve that one). `text` is anything the tenant has just added.
export function ownerNeeded(t, text = "") {
  const words = [t?.title, t?.description, text].filter(Boolean).join("\n");
  return !!t?.is_emergency || String(t?.priority || "").toLowerCase() === "emergency" || assessSeverity(words)?.level === "emergency"
    || ownerTopic(words)?.topic === "incident" || isDrastic(null, words);
}

// Whether the manager may go ahead at this price without the owner.
const withinLimit = (t, amount) => Number(amount) > 0 && Number(amount) <= (Number(t?.units?.properties?.approval_threshold) || 0);

// The manager's version: a link they can open, and no "approve" button (approving spend is the owner's).
const forManager = (s, id) => String(s ?? "").split("/landlord/maintenance").join(`/manager/maintenance/${id}`)
  .split("/landlord/inspections").join("/manager/maintenance?tab=inspections").replace(/(?:✓ )?Review (?:&amp;|&) approve →/g, "View ticket →");

// Sends one management email to the right people: manager(s), plus the owner when ownerToo. Two separate emails, so
// neither can hold up the other. The news always reaches somebody: with no manager, or when the manager's email isn't
// confirmed sent, it goes to the owner. Returns deliver()'s result plus toOwner.
export async function deliverToManagement({ db, send, env, ticketId = null, linkId = ticketId, propertyId, ownerToo = false, key, label, email, successNote = null, retryDelayMs }) {
  const owner = managementRecipients(env || {});
  const shared = new Set(ownerToo && owner.ok ? owner.recipients.map((x) => x.toLowerCase()) : []);
  const managers = (await propertyManagerEmails(db, propertyId)).filter((x) => !shared.has(x.toLowerCase()));
  if (managers.length) {
    const sent = await deliver({ db, send, ticketId, to: managers, key: `${key}:manager`, label: `${label} (property manager)`, retryDelayMs, successNote: ownerToo ? null : successNote,
      email: { subject: email.subject, html: forManager(email.html, linkId), text: forManager(email.text, linkId) } });
    if (!ownerToo && ["sent", "duplicate"].includes(sent.status)) return { ...sent, toOwner: false };
  }
  if (!owner.ok) {
    console.error("[notify]", owner.error);
    if (ticketId) await note(db, ticketId, `Email FAILED — ${label}: no management email is configured (LANDLORD_EMAIL).`);
    return { status: "failed", error: owner.code, toOwner: false };
  }
  return { ...(await deliver({ db, send, ticketId, to: owner.recipients, key, label, retryDelayMs, successNote, email })), toOwner: true };
}

// Sends one email and returns { status: "sent" | "failed" | "unconfirmed" | "duplicate", ... }.
// key is a base ("maintenance-created:<id>"); the payload hash is appended here, so a changed payload can
// never reuse a key. Records a ticket note unless sent (and on success when successNote is given).
export async function deliver({ db, send, ticketId, to, email, key, label, successNote = null, retryDelayMs }) {
  const args = { to, subject: email.subject, html: email.html, text: email.text };
  const r = await sendEmailReliably({ ...args, idempotencyKey: payloadKey(key, args) }, { send, retryDelayMs });
  if (r.ok) {
    if (ticketId && successNote) await note(db, ticketId, successNote);
    return { status: "sent", provider_id: r.data?.id ?? null, attempts: r.attempts };
  }
  const error = String(r.error || "send failed").slice(0, 200);
  if (r.result === "duplicate") return { status: "duplicate", attempts: r.attempts };
  if (r.result === "unconfirmed") {
    console.error(`[notify] ${label} email unconfirmed:`, error);
    if (ticketId) await note(db, ticketId, `Email NOT CONFIRMED — ${label}: ${error}. It may or may not have arrived; check the inbox and follow up directly.`);
    return { status: "unconfirmed", error, attempts: r.attempts };
  }
  console.error(`[notify] ${label} email failed:`, error);
  if (ticketId) await note(db, ticketId, `Email FAILED — ${label}: ${error}. Follow up directly.`);
  return { status: "failed", error, attempts: r.attempts };
}

// ── Tenant events ────────────────────────────────────────────

// A tenant submitted a ticket (or a landlord asks to re-send the alert for one).
export async function maintenanceCreated({ db, send, sms = sendEmergencySms, env, caller, body, retryDelayMs, now = () => Date.now() }) {
  const t = await loadTicket(db, body?.ticket_id);
  if (!isLandlord(caller)) {
    if (t.tenants?.user_id !== uid(caller)) throw new NotifyError(403, "Not your ticket");
    const created = Date.parse(t.created_at);
    if (!Number.isFinite(created) || now() - created > TENANT_ALERT_WINDOW_MS) throw new NotifyError(409, "This request's alert can no longer be raised from the tenant portal");
  }

  // Severity from the ticket text: emergency (alert + safety guidance + this property's verified contacts),
  // priority (labelled in the management email; no alert, no SMS), or routine (a normal new-request email).
  const severity = assessSeverity(`${t.title || ""}\n${t.description || ""}`);
  const detected = severity?.level === "emergency" ? severity : null;
  const emergency = detected || (t.is_emergency ? { kind: "reported", lifeSafety: false } : null);
  const contacts = detected ? contactsFromEnv({ propertyId: t.units?.property_id, kind: detected.kind }, env || {}) : [];
  const guidance = detected ? { kind: detected.kind, lifeSafety: detected.lifeSafety, guidance: [detected.guidance, formatContacts(contacts)].filter(Boolean).join(" "),
    ...(contacts.length ? { contacts: contacts.map(({ label, name, phone, hours }) => ({ label, name, phone, hours })) } : {}) } : null;
  const priority = !emergency && severity?.level === "priority" ? { kind: severity.kind, reason: severity.reason } : null;
  // Owner-operated routing (api/_lib/ownerRouting.js): operations / incident reports, and specialist trades.
  const topic = ownerTopic(`${t.title || ""}\n${t.description || ""}`);
  const specialist = specialistFor(t);
  const noProvider = Boolean(detected && specialist && contacts.length === 0);

  const notes = await trustedNotes(db, t.id);
  // Already emailed for this ticket (a retried or repeated call): no second email.
  const emailed = notes.some((c) => String(c.body || "").startsWith(CREATED_NOTE));

  let result = { status: "duplicate" };
  if (!emailed) {
    const label = emergency ? "emergency maintenance alert" : topic ? `${topic.topic} maintenance request` : priority ? "priority maintenance request" : "new maintenance request";
    result = await deliverToManagement({ db, send, env, ticketId: t.id, propertyId: t.units?.property_id, ownerToo: !!emergency || ownerNeeded(t), key: `maintenance-created:${t.id}`, label, retryDelayMs,
      email: T.maintenanceCreatedEmail({ ticket: ticketView(t), emergency, priority, topic, specialist, noProvider }), successNote: `${CREATED_NOTE}.` });

    // Non-emergency tickets the owner was emailed about: text them too. Emergencies use the emergency SMS path below.
    if (!emergency && result.toOwner && result.status !== "duplicate") {
      const v = ticketView(t);
      const where = [v.propertyName, v.unitNumber && `Unit ${v.unitNumber}`].filter(Boolean).join(" ");
      const prefix = priority ? "[Modus] Priority ticket" : "[Modus] New ticket";
      await landlordSms(`${prefix}: ${v.title}${where ? ` — ${where}` : ""} — ${v.tenantName || "Tenant"}. View: ${APP_URL}/landlord/maintenance`, env);
    }
  }

  // Emergency SMS: at most one attempt per ticket. The "sending" note is written BEFORE Twilio is called;
  // any earlier trusted SMS note (sending, accepted, failed, not sent) means no further SMS for this ticket.
  // Residual race (documented): two requests overlapping within milliseconds could both pass this check;
  // the tenant window above and the single call from the form keep that to an edge case.
  let smsStatus = null;
  if (emergency && !notes.some((c) => String(c.body || "").startsWith(SMS_NOTE))) {
    const v = ticketView(t);
    const smsArgs = { env, body: smsBody(["[Modus] EMERGENCY maintenance", String(emergency.kind).replace(/_/g, " "), [v.propertyName, v.unitNumber && `Unit ${v.unitNumber}`].filter(Boolean).join(" "), v.tenantName, v.title, `${APP_URL}/landlord/maintenance`]) };
    const cfgProbe = await sms({ ...smsArgs, dryRun: true });   // disabled / not_configured → no claim, no send
    if (cfgProbe?.status === "ready") {
      await note(db, t.id, `${SMS_NOTE}: sending.`);
      const r = await sms(smsArgs);
      smsStatus = r.status;
      if (r.status === "accepted") await note(db, t.id, `${SMS_NOTE} accepted by Twilio for delivery (delivery not confirmed).`);
      else await note(db, t.id, `${SMS_NOTE} FAILED: ${r.error || r.status}. Call management directly.`);
    } else {
      smsStatus = cfgProbe?.status || "not_sent";
    }
  } else if (emergency) {
    smsStatus = "duplicate";
  }
  return { ...result, emergency: guidance, ...(priority ? { priority: priority.kind } : {}), ...(topic ? { topic: topic.topic } : {}), ...(smsStatus ? { sms: smsStatus } : {}) };
}

// A tenant replied on their household's ticket (the filer, or a co-tenant on the same lease: tickets are shared
// with the household). The comment must exist, be theirs, and be tenant-visible.
export async function tenantComment({ db, send, env, caller, body, retryDelayMs }) {
  const t = await loadTicket(db, body?.ticket_id);
  if (t.tenants?.user_id !== uid(caller) && !(await isHouseholdMember(db, { anchorTenantId: t.tenant_id, userId: uid(caller) }))) {
    throw new NotifyError(403, "Not your ticket");
  }
  const c = await loadComment(db, body?.comment_id, t.id);
  if (c.author_id !== uid(caller) || c.visible_to_tenant !== true || (c.author_type ?? "tenant") !== "tenant") throw new NotifyError(403, "Not your comment");
  const label = "tenant reply";
  const result = await deliverToManagement({ db, send, env, ticketId: t.id, propertyId: t.units?.property_id, ownerToo: ownerNeeded(t, c.body), key: `tenant-comment:${c.id}`, label, retryDelayMs,
    email: T.tenantReplyEmail({ ticket: ticketView(t), tenantName: t.tenants?.name, commentBody: c.body }) });
  // SMS only for urgent/emergency tickets — routine back-and-forth is email only.
  const pr = String(t.priority || "").toLowerCase();
  if (result.toOwner && result.status !== "duplicate" && (t.is_emergency || pr === "urgent" || pr === "emergency")) {
    const v = ticketView(t);
    await landlordSms(`[Modus] Reply on ${pr === "urgent" || pr === "emergency" ? "urgent" : "emergency"} ticket: ${v.title} — ${v.tenantName || "Tenant"}. View: ${APP_URL}/landlord/maintenance`, env);
  }
  return result;
}

// A tenant completed their move-in walkthrough.
export async function inspectionCompleted({ db, send, env, caller, body, retryDelayMs }) {
  const id = requireUuid(body?.inspection_id, "inspection_id");
  const { data: i, error } = await db.from("inspections")
    .select("id, status, tenant_signature, tenant_signed_at, tenant_photos, tenants(id, name, user_id, units(unit_number, property_id, properties(name)))")
    .eq("id", id).maybeSingle();
  if (error) throw new NotifyError(500, "Could not load the inspection");
  if (!i) throw new NotifyError(404, "Inspection not found");
  if (!isLandlord(caller) && i.tenants?.user_id !== uid(caller)) throw new NotifyError(403, "Not your inspection");
  if (i.status !== "tenant_complete") throw new NotifyError(409, "Inspection is not complete");
  const signedAt = i.tenant_signed_at ? new Date(i.tenant_signed_at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) : "";
  return deliverToManagement({ db, send, env, propertyId: i.tenants?.units?.property_id, key: `inspection-complete:${i.id}`, label: "walkthrough complete", retryDelayMs,
    email: T.inspectionCompleteEmail({ tenantName: i.tenants?.name, signature: i.tenant_signature, signedAt, photoCount: Array.isArray(i.tenant_photos) ? i.tenant_photos.length : 0,
      propertyName: i.tenants?.units?.properties?.name, unitNumber: i.tenants?.units?.unit_number }) });
}

async function loadComment(db, commentId, ticketId) {
  commentId = requireUuid(commentId, "comment_id");
  const { data, error } = await db.from("maintenance_comments").select("*").eq("id", commentId).maybeSingle();
  if (error) throw new NotifyError(500, "Could not load the comment");
  if (!data || data.request_id !== ticketId) throw new NotifyError(404, "Comment not found on this ticket");
  return data;
}

// ── Landlord events ──────────────────────────────────────────

function requireLandlord(caller) { if (!isLandlord(caller)) throw new NotifyError(403, "Landlord access required"); }

// Tenant-facing maintenance updates go to everyone on the ticket's lease (one email each), not only the filer.
// Each recipient has their own idempotency key, so a retry or a double click never sends anyone a second copy.
async function toHousehold({ db, send, t, keyBase, label, retryDelayMs, build }) {
  const { recipients } = await householdRecipients(db, { anchorTenantId: t.tenant_id, anchor: t.tenants });
  if (!recipients.length) return { status: "skipped", reason: "tenant has no valid email" };
  const results = [];
  for (const r of recipients) {
    results.push(await deliver({ db, send, ticketId: t.id, to: [r.email], key: `${keyBase}:${r.tenantId}`, label: `${label} (${r.name || "tenant"})`, retryDelayMs, email: build(r) }));
  }
  return summarize(results);
}
// One status for the event, plus each recipient's outcome: "sent" if any was sent and none failed.
function summarize(results) {
  const by = (s) => results.filter((r) => r.status === s).length;
  const status = by("failed") ? "failed" : by("unconfirmed") ? "unconfirmed" : by("sent") ? "sent" : "duplicate";
  return { status, recipients: results.length, sent: by("sent"), duplicate: by("duplicate"), failed: by("failed"), unconfirmed: by("unconfirmed") };
}

export async function ticketStatus({ db, send, env, caller, body, retryDelayMs }) {
  requireLandlord(caller);
  const t = await loadTicket(db, body?.ticket_id);
  const result = await toHousehold({ db, send, t, keyBase: `ticket-status:${t.id}:${t.status}:${t.updated_at || ""}`, label: "status update to tenant", retryDelayMs,
    build: (r) => T.ticketStatusEmail({ tenantName: r.name, ticketTitle: t.title, status: t.status, ticketId: t.id }) });
  if (result.status === "skipped") return result;
  // SMS tenant only for meaningful status changes they should act on.
  const s = String(t.status || "").toLowerCase();
  if (result.status !== "duplicate" && (s === "in_progress" || s === "resolved")) {
    const label = s === "in_progress" ? "In Progress" : "Resolved";
    await tenantSms(t.tenants?.phone, `[Modus] Your ticket "${t.title}" is now ${label}. View: ${APP_URL}/tenant/maintenance/${t.id}`, env);
  }
  return result;
}

export async function landlordComment({ db, send, env, caller, body, retryDelayMs }) {
  requireLandlord(caller);
  const t = await loadTicket(db, body?.ticket_id);
  const c = await loadComment(db, body?.comment_id, t.id);
  if (c.visible_to_tenant !== true) throw new NotifyError(409, "Comment is not visible to the tenant");
  const result = await toHousehold({ db, send, t, keyBase: `landlord-comment:${c.id}`, label: "message to tenant", retryDelayMs,
    build: (r) => T.landlordCommentEmail({ tenantName: r.name, ticketTitle: t.title, commentBody: c.body, ticketId: t.id }) });
  if (result.status === "skipped") return result;
  if (result.status !== "duplicate") {
    await tenantSms(t.tenants?.phone, `[Modus] New message on your ticket "${t.title}". View: ${APP_URL}/tenant/maintenance/${t.id}`, env);
  }
  return result;
}

export async function vendorEmailFor(db, t) {
  if (isValidEmail(t.vendor_email)) return t.vendor_email;
  if (!t.vendor_name) return null;
  const { data } = await db.from("vendors").select("email").eq("name", t.vendor_name).maybeSingle();
  return isValidEmail(data?.email) ? data.email : null;
}

export async function vendorApproved({ db, send, caller, body, retryDelayMs }) {
  requireLandlord(caller);
  const t = await loadTicket(db, body?.ticket_id);
  const stage = body?.stage === "quote" ? "quote" : "work";
  if (stage === "quote" && !t.quote_approved_at) throw new NotifyError(409, "Quote is not approved");
  if (stage === "work" && t.status !== "resolved") throw new NotifyError(409, "Work is not approved");
  const email = await vendorEmailFor(db, t);
  if (!email) return { status: "skipped", reason: "vendor has no valid email" };
  return deliver({ db, send, ticketId: t.id, to: [email], key: `vendor-approved:${stage}:${t.id}`, label: `${stage} approval to vendor`, retryDelayMs,
    email: T.vendorApprovedEmail({ vendorName: t.vendor_name, ticketTitle: t.title, propertyName: t.units?.properties?.name, stage }) });
}

export async function vendorMoreWork({ db, send, caller, body, retryDelayMs }) {
  requireLandlord(caller);
  const t = await loadTicket(db, body?.ticket_id);
  const c = await loadComment(db, body?.comment_id, t.id);
  if (c.author_type !== "pm_to_vendor") throw new NotifyError(409, "Not a request to the vendor");
  if (!t.vendor_token) return { status: "skipped", reason: "ticket has no vendor link" };
  const email = await vendorEmailFor(db, t);
  if (!email) return { status: "skipped", reason: "vendor has no valid email" };
  const notes = String(c.body || "").replace(/^PM requested more work:\s*/, "");
  return deliver({ db, send, ticketId: t.id, to: [email], key: `vendor-more-work:${c.id}`, label: "rework request to vendor", retryDelayMs,
    email: T.vendorMoreWorkEmail({ vendorName: t.vendor_name, ticketTitle: t.title, pmNotes: notes, vendorLink: `${APP_URL}/vendor/${encodeURIComponent(t.vendor_token)}` }) });
}

// ── Vendor events (called by api/vendor-ticket.js with the session-bound ticket) ──

export async function vendorQuoteSubmitted({ db, send, env, ticket, retryDelayMs }) {
  const t = await loadTicket(db, ticket.id);
  const label = "vendor quote";
  // A quote above the property's limit is the owner's decision; with no limit set, every quote is.
  const ownerToo = !withinLimit(t, t.quote_amount) || ownerNeeded(t);
  return deliverToManagement({ db, send, env, ticketId: t.id, propertyId: t.units?.property_id, ownerToo, key: `vendor-quote:${t.id}:${t.quote_submitted_at || ""}`, label, retryDelayMs,
    email: T.vendorQuoteEmail({ ticket: ticketView(t), vendorName: t.vendor_name, quoteAmount: t.quote_amount, quoteNotes: t.quote_notes }) });
}

// actionAt: when the vendor marked the work complete (one key per completion, so a rework-and-resubmit
// is a new notification while retries of the same one are not).
export async function vendorWorkCompleted({ db, send, env, ticket, actionAt, retryDelayMs }) {
  const t = await loadTicket(db, ticket.id);
  const label = "vendor work complete";
  return deliverToManagement({ db, send, env, ticketId: t.id, propertyId: t.units?.property_id, ownerToo: ownerNeeded(t) || (!!t.invoice_url && !withinLimit(t, t.invoice_amount)), key: `vendor-complete:${t.id}:${actionAt || t.updated_at || ""}`, label, retryDelayMs,
    email: T.vendorCompleteEmail({ ticket: ticketView(t), vendorName: t.vendor_name, hasInvoice: !!t.invoice_url, invoiceNotes: t.invoice_notes }) });
}

// ── Server-side safety net for new-ticket alerts ─────────────
// The tenant's browser asks for the new-request alert right after saving the ticket. If the tab closes or the
// network drops before that request reaches the server, management would never be told. This sweep finds recent
// open tickets with no "Management emailed" note and sends the missed alert through maintenanceCreated (same
// template, same idempotency key, same "already emailed" check — so it never double-sends).
// - Never sends SMS (a late emergency SMS could mislead; the email says EMERGENCY if it was one).
// - Skips tickets younger than SWEEP_GRACE_MS (the browser's own request may still be in flight).
// - Doesn't retry an "unconfirmed" send (it may have arrived) and gives up after SWEEP_MAX_FAILURES failure notes;
//   both stay visible on the ticket and in the daily recap.
// Runs through api/_lib/safetySweep.js: daily recap cron, every landlord page load, and every tenant page load (that
// tenant's tickets only); also the landlord event maintenance_sweep.
export const SWEEP_WINDOW_MS = 48 * 60 * 60 * 1000;
export const SWEEP_GRACE_MS = 2 * 60 * 1000;
export const SWEEP_MAX_SENDS = 20;
export const SWEEP_MAX_FAILURES = 3;
const SWEEP_CALLER = Object.freeze({ role: "landlord", user: { id: null }, sweep: true });
const noSms = async () => ({ status: "not_sent" });

export async function sweepMissedTicketAlerts({ db, send, env, now = () => Date.now(), retryDelayMs, tenantId = null } = {}) {
  const out = { status: "ok", checked: 0, sent: 0, failed: 0, already: 0, skipped: 0, tickets: [] };
  const since = new Date(now() - SWEEP_WINDOW_MS).toISOString();
  const until = new Date(now() - SWEEP_GRACE_MS).toISOString();
  let q = db.from("maintenance_requests").select("id, created_at, status")
    .gte("created_at", since).lte("created_at", until).neq("status", "resolved");
  if (tenantId) q = q.eq("tenant_id", tenantId);
  const { data: tickets, error } = await q.order("created_at", { ascending: true }).limit(200);
  if (error) { console.error("[notify-sweep] load failed:", error.message || error); return { ...out, status: "failed" }; }
  for (const t of tickets || []) {
    out.checked++;
    const notes = await trustedNotes(db, t.id);
    const bodies = notes.map((c) => String(c.body || ""));
    if (bodies.some((b) => b.startsWith(CREATED_NOTE))) { out.already++; continue; }
    const unconfirmed = bodies.some((b) => b.startsWith("Email NOT CONFIRMED") && /maintenance (alert|request)/.test(b));
    const failures = bodies.filter((b) => b.startsWith("Email FAILED") && /maintenance (alert|request)/.test(b)).length;
    if (unconfirmed || failures >= SWEEP_MAX_FAILURES) { out.skipped++; continue; }
    if (out.sent + out.failed >= SWEEP_MAX_SENDS) { out.skipped++; continue; }
    let r;
    try {
      r = await maintenanceCreated({ db, send, sms: noSms, env, caller: SWEEP_CALLER, body: { ticket_id: t.id }, retryDelayMs, now });
    } catch (e) {
      r = { status: "failed", error: e?.message || String(e) };
    }
    if (r.status === "sent") out.sent++;
    else if (r.status === "duplicate") out.already++;
    else out.failed++;
    out.tickets.push({ id: t.id, status: r.status });
  }
  if (out.sent || out.failed) console.log("[notify-sweep]", JSON.stringify({ checked: out.checked, sent: out.sent, failed: out.failed, skipped: out.skipped }));
  return out;
}

// Landlord event: run the sweep (the maintenance page calls it on load).
export async function maintenanceSweep({ db, send, env, caller, retryDelayMs }) {
  if (!isLandlord(caller)) throw new NotifyError(403, "Management only");
  const r = await sweepMissedTicketAlerts({ db, send, env, retryDelayMs });
  return { status: r.status, checked: r.checked, sent: r.sent, failed: r.failed, skipped: r.skipped };
}

export const TENANT_EVENTS = Object.freeze({ maintenance_created: maintenanceCreated, tenant_comment: tenantComment, inspection_completed: inspectionCompleted });
export const LANDLORD_EVENTS = Object.freeze({ ticket_status: ticketStatus, landlord_comment: landlordComment, vendor_approved: vendorApproved, vendor_more_work: vendorMoreWork, maintenance_sweep: maintenanceSweep });
export const EVENTS = Object.freeze({ ...TENANT_EVENTS, ...LANDLORD_EVENTS });
