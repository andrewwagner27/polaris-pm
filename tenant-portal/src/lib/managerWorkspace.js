// Rules behind the manager workspace (pure: no React, no Supabase; unit-tested in tests/manager-workspace.test.mjs).
// Every page and badge derives from these, so Home, the sidebar and the detail pages can never disagree.
//
// Facts only. In particular about money: managers cannot read the owner's receivables ledger, so nothing here says what
// a tenant owes. Rent is described by the payments on record against the rent on file.
import { paymentCents } from "./accounting.js";

export const DAY = 864e5;

// ── Dates ──────────────────────────────────────────────────────────────────
// Date-only columns ("2026-12-13") are calendar days: parse at local noon so they never slip to the day before.
export function parseDay(v) {
  if (!v) return null;
  const s = String(v);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
// Whole calendar days from `now` to `v` (0 = today, negative = past); null if there is no date.
export function daysUntil(v, now = new Date()) {
  const d = parseDay(v);
  return d ? Math.round((midnight(d) - midnight(now)) / DAY) : null;
}
export const fmtDay = (v, opts = { month: "short", day: "numeric" }) => parseDay(v)?.toLocaleDateString("en-US", opts) ?? "—";
export const fmtTime = (v) => parseDay(v)?.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) ?? "";
export function dueLabel(days) {
  if (days == null) return "";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return days > 0 ? `In ${days} days` : `${-days} ${days === -1 ? "day" : "days"} ago`;
}
export function waitLabel(iso, now = new Date()) {
  const h = Math.max(0, Math.floor((now - new Date(iso)) / 36e5));
  if (!iso || !Number.isFinite(h)) return "";
  return h < 1 ? "under an hour" : h < 48 ? `${h} ${h === 1 ? "hour" : "hours"}` : `${Math.floor(h / 24)} days`;
}
export const money = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

// ── Joining and scoping ────────────────────────────────────────────────────
// raw = rows as the database returned them (RLS already limited them to this manager's properties).
// propertyIds = the properties picked in the selector; empty means all. This is a display filter, never a permission.
// Units in the order people read them: 1, 2, 10 (not 1, 10, 2), grouped by property.
export const byUnit = (a, b) => String(a?.property?.name || "").localeCompare(String(b?.property?.name || ""))
  || String(a?.unit_number || "").localeCompare(String(b?.unit_number || ""), "en", { numeric: true });

export function buildWorkspace(raw, propertyIds = []) {
  const pick = new Set(propertyIds);
  const inScope = (pid) => pick.size === 0 || pick.has(pid);
  const properties = (raw.properties || []).filter((p) => inScope(p.id));
  const propertyById = new Map(properties.map((p) => [p.id, p]));
  const units = (raw.units || []).filter((u) => propertyById.has(u.property_id))
    .map((u) => ({ ...u, property: propertyById.get(u.property_id) })).sort(byUnit);
  const unitById = new Map(units.map((u) => [u.id, u]));
  // Archived tenants no longer live in the unit, but their records (messages, tickets) still resolve to a name.
  const insuranceByTenant = new Map((raw.insurance || []).map((report) => [report.tenant_id, report]));
  const everyone = (raw.tenants || []).filter((t) => unitById.has(t.unit_id)).map((t) => ({ ...t, unit: unitById.get(t.unit_id), insuranceReport: insuranceByTenant.get(t.id) }));
  const tenantById = new Map(everyone.map((t) => [t.id, t]));
  const tenants = everyone.filter((t) => !t.archived && t.status !== "inactive");
  const byTenant = (rows) => (rows || []).filter((r) => tenantById.has(r.tenant_id)).map((r) => ({ ...r, tenant: tenantById.get(r.tenant_id) }));
  return {
    properties, units, tenants, tenantById, unitById,
    tickets: (raw.tickets || []).filter((t) => unitById.has(t.unit_id)).map((t) => ({ ...t, unit: unitById.get(t.unit_id), tenant: tenantById.get(t.tenant_id) || null })),
    messages: byTenant(raw.messages), inspections: byTenant(raw.inspections),
    payments: (raw.payments || []).filter((p) => tenantById.has(p.tenant_id) || unitById.has(p.unit_id)),
    approvals: (raw.approvals || []).filter((a) => propertyById.has(a.property_id)).map((a) => ({ ...a, property: propertyById.get(a.property_id) })),
    // A lead with no unit yet belongs to no property: show it only when nothing is filtered out.
    prospects: (raw.prospects || []).filter((p) => (p.unit_id ? unitById.has(p.unit_id) : pick.size === 0)).map((p) => ({ ...p, unit: unitById.get(p.unit_id) || null })),
  };
}

export const unitName = (unit) => (unit?.unit_number ? `Unit ${unit.unit_number}` : "");
export const placeOf = (unit) => [unit?.property?.name, unitName(unit)].filter(Boolean).join(" · ") || "No unit";
const namesOf = (list) => list.map((t) => t.name || "Tenant").join(" & ");

// ── Conversations ──────────────────────────────────────────────────────────
// Who wrote a message. The assistant writes with sender_id null or an agent_name. Tenants write as their login; texts
// that arrive by SMS can carry the tenant's record id instead. Anyone else is staff (owner or manager).
export function messageFrom(m, tenant) {
  if (m.agent_name || m.sender_id == null) return "ai";
  if (m.sender_id === tenant?.user_id || m.sender_id === tenant?.id) return "tenant";
  return "staff";
}

// One thread per tenant, most in need of a reply first. A thread needs a reply when the tenant wrote last; an answer
// from the assistant counts as handled but is labelled, because no person has seen it yet.
export function buildThreads(ws) {
  const byTenant = new Map();
  for (const m of ws.messages) (byTenant.get(m.tenant_id) || byTenant.set(m.tenant_id, []).get(m.tenant_id)).push(m);
  const threads = ws.tenants.map((tenant) => {
    const messages = (byTenant.get(tenant.id) || []).slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const last = messages.at(-1) || null;
    const lastFrom = last ? messageFrom(last, tenant) : null;
    // Waiting since the first tenant message that nobody has answered.
    let waitingSince = null;
    if (lastFrom === "tenant") for (let i = messages.length - 1; i >= 0 && messageFrom(messages[i], tenant) === "tenant"; i--) waitingSince = messages[i].created_at;
    return { tenant, messages, last, lastFrom, waitingSince, state: lastFrom === "tenant" ? "needs_reply" : lastFrom === "ai" ? "ai_replied" : last ? "answered" : "empty" };
  });
  const rank = { needs_reply: 0, ai_replied: 1, answered: 2, empty: 3 };
  return threads.sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === "needs_reply" ? new Date(a.waitingSince) - new Date(b.waitingSince) : new Date(b.last?.created_at || 0) - new Date(a.last?.created_at || 0))
    || String(a.tenant.name).localeCompare(String(b.tenant.name)));
}

// ── Maintenance ────────────────────────────────────────────────────────────
// The statuses the rest of Modus uses (owner, vendor and tenant screens). Nothing else may be written.
export const TICKET_STATUS = { open: "Open", quote_submitted: "Quote received", in_progress: "In progress", pending_review: "Work to review", resolved: "Resolved" };
export const isClosed = (t) => ["resolved", "completed", "cancelled"].includes(t.status);
export const isUrgent = (t) => !!t.is_emergency || t.priority === "urgent";
export const awaitingOwner = (t) => !!t.owner_approval_required && !t.owner_approved_at;

// The next step on a ticket → { label, severity: 0 now | 1 today | 2 soon | 3 no action needed, tag }.
export function ticketStep(t, now = new Date()) {
  if (isClosed(t)) return { label: "Closed", severity: 3, tag: "Resolved" };
  const visit = daysUntil(t.scheduled_date, now);
  const age = Math.floor((now - new Date(t.created_at)) / DAY);
  if (isUrgent(t) && !t.vendor_name) return { label: "Arrange a vendor now", severity: 0, tag: t.is_emergency ? "Emergency" : "Urgent" };
  if (t.status === "pending_review") return { label: "Check the finished work, then close it", severity: 1, tag: "Review work" };
  if (visit != null && visit < 0) return { label: `Visit was ${fmtDay(t.scheduled_date)}: confirm it happened`, severity: 1, tag: "Visit overdue" };
  if (awaitingOwner(t)) return { label: "Waiting on owner approval", severity: 2, tag: "With owner" };
  if (t.status === "quote_submitted") return { label: "Review the vendor's quote", severity: 1, tag: "Quote received" };
  if (isUrgent(t)) return { label: visit === 0 ? `${t.vendor_name} visits today: confirm the fix` : visit != null ? `${t.vendor_name} visits ${fmtDay(t.scheduled_date)}` : `Chase ${t.vendor_name} for a visit date`, severity: visit > 0 ? 2 : 1, tag: "Urgent" };
  if (!t.vendor_name) return { label: "Assign a vendor", severity: age >= 2 ? 1 : 2, tag: "No vendor" };
  if (visit == null) return { label: `Get a visit date from ${t.vendor_name}`, severity: 2, tag: "Not scheduled" };
  return { label: `${t.vendor_name} visits ${visit === 0 ? "today" : fmtDay(t.scheduled_date)}`, severity: 3, tag: "Scheduled" };
}

// ── Rent: payments on record for this month's rent, per occupied unit (a household pays together) ──
// Many tenants pay a few days early, so a month's rent runs from EARLY_DAYS before its rent day until EARLY_DAYS before
// the next one. Early money counts for the coming month, unless the month before has no rent at all: then it is late
// rent for that month. Which charge a payment really settled is only in the owner's ledger, which managers can't read.
export const EARLY_DAYS = 10;
const FULL_WITHIN_CENTS = 100;   // a payment a few cents short (e.g. $1,249.99 of $1,250) is the full rent
const PROCESSING = ["pending", "processing"], FAILED = ["failed", "returned"];
export const RENT = {
  failed:     { label: "Payment failed",      exception: true },
  unrecorded: { label: "No payment recorded", exception: true },
  partial:    { label: "Part received",         exception: true },
  processing: { label: "Processing",          exception: false },
  upcoming:   { label: "Not due yet",         exception: false },
  paid:       { label: "Rent received",         exception: false },
  no_rent:    { label: "No rent on file",     exception: false },
};
// Only payments recorded as Rent. "Pet Rent", deposits, fees and uncategorised payments never count towards rent.
const isRentPayment = (p) => String(p.category || "").trim().toLowerCase() === "rent";
export function rentRows(ws, now = new Date()) {
  return ws.units.map((unit) => {
    const household = ws.tenants.filter((t) => t.unit_id === unit.id);
    if (!household.length) return null;
    const ids = new Set(household.map((t) => t.id));
    const when = (p) => parseDay(p.due_date || p.paid_at || p.created_at);
    const dueDay = household[0].rent_due_day || 1;
    const rentDay = (offset) => {   // noon on the rent day, `offset` months from now (a short month uses its last day)
      const y = now.getFullYear(), m = now.getMonth() + offset;
      return new Date(y, m, Math.min(dueDay, new Date(y, m + 1, 0).getDate()), 12);
    };
    const opens = (offset) => { const d = rentDay(offset); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - EARLY_DAYS); };
    const rentPayments = ws.payments.filter((p) => ids.has(p.tenant_id) && !p.voided_at && isRentPayment(p))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const between = (from, to) => rentPayments.filter((p) => when(p) >= from && when(p) < to);
    const counts = (list) => list.some((p) => !FAILED.includes(String(p.status || "").toLowerCase()));
    const started = household.map((t) => parseDay(t.lease_start)).filter(Boolean).sort((a, b) => a - b)[0];
    // Did last month's rent get nothing, although they already lived here? Then the early days belong to last month.
    const owedBefore = started && started <= rentDay(-1) && !counts(between(opens(-1), opens(0)));
    let mine = between(owedBefore ? rentDay(0).setHours(0, 0, 0, 0) : opens(0), opens(1));
    if (!counts(mine)) mine = [...between(opens(1), Infinity), ...mine];   // nothing yet: rent this late is still this month's
    const total = (states) => mine.filter((p) => states.includes(String(p.status || "").toLowerCase())).reduce((s, p) => s + (Number(paymentCents(p)) || 0), 0);
    const rentCents = Math.round(Number(unit.rent_amount || 0) * 100), paidCents = total(["paid"]), processingCents = total(PROCESSING);
    const failure = mine.find((p) => FAILED.includes(String(p.status || "").toLowerCase())) || null;
    const due = rentDay(0), start = started, full = rentCents - FULL_WITHIN_CENTS;
    const daysPast = -daysUntil(due, now);
    let status;
    if (rentCents <= 0) status = "no_rent";
    else if (paidCents >= full) status = "paid";
    else if (paidCents + processingCents >= full) status = "processing";
    else if (failure) status = "failed";
    else if (paidCents + processingCents > 0) status = "partial";
    else if (daysPast > 0 && !(start && start > due)) status = "unrecorded";
    else status = "upcoming";
    return { unit, household, names: namesOf(household), status, rentCents, paidCents, processingCents, failure, due, daysPast, autopay: household.some((t) => t.autopay_enabled), exception: RENT[status].exception };
  }).filter(Boolean);
}
export const monthName = (d) => d.toLocaleDateString("en-US", { month: "long" });
export function rentDetail(r) {
  if (r.status === "failed") return `${money(Number(paymentCents(r.failure)) || 0)} ${String(r.failure.status).toLowerCase()} ${fmtDay(r.failure.created_at)}${r.failure.failure_reason ? `: ${r.failure.failure_reason}` : ""}`;
  if (r.status === "partial") return `${money(r.paidCents + r.processingCents)} recorded for ${monthName(r.due)}${r.processingCents ? ` (${money(r.processingCents)} still processing)` : ""}, rent on file is ${money(r.rentCents)}`;
  if (r.status === "processing") return `${money(r.processingCents)} on its way, not settled yet`;
  if (r.status === "unrecorded") return `Nothing recorded for ${monthName(r.due)}, rent day was ${fmtDay(r.due)}`;
  if (r.status === "upcoming") return `Rent day is ${fmtDay(r.due)}`;
  if (r.status === "paid") return `${money(r.paidCents)} recorded for ${monthName(r.due)}`;
  return "Ask the owner to add the rent amount";
}

// ── Insurance ──────────────────────────────────────────────────────────────
// Optional for tenants, so having no document is information, not an exception. Modus records a document and an expiry date. No document means we don't know, not that there is no cover.
export const INSURANCE = {
  proof_needed: { label: "Proof needed", note: () => "Resident reported coverage without uploading proof", exception: true },
  pending: { label: "Pending review", note: () => "Resident uploaded proof for review", exception: true },
  follow_up: { label: "Needs follow-up", note: (t) => t.insuranceReport.prior_provider === "hemlane" ? "Possible coverage through Hemlane" : "Resident is unsure about coverage", exception: true },
  no_coverage: { label: "No coverage reported", note: () => "Resident reported having no policy", exception: false },
  expired:     { label: "Expired",             note: (t) => `Policy on file ended ${fmtDay(t.insuranceReport?.verified_expires_on || t.insurance_expires)}`, exception: true },
  expiring:    { label: "Expiring soon",       note: (t) => `Policy on file ends ${fmtDay(t.insuranceReport?.verified_expires_on || t.insurance_expires)}`, exception: true },
  no_document: { label: "No document on file", note: () => "Coverage not confirmed either way", exception: false },
  no_expiry:   { label: "Expiry date missing", note: () => "Document on file without an end date", exception: true },
  current:     { label: "Current",             note: (t) => `Ends ${fmtDay(t.insuranceReport?.verified_expires_on || t.insurance_expires, { month: "short", day: "numeric", year: "numeric" })}`, exception: false },
};
export function insuranceStatus(t, now = new Date()) {
  const report = t.insuranceReport;
  if (report && !report.verified_expires_on) {
    if (report.proof_path) return "pending";
    return { yes: "proof_needed", no: "no_coverage", unsure: "follow_up" }[report.answer];
  }
  const days = daysUntil(report?.verified_expires_on || t.insurance_expires, now);
  if (days != null && days < 0) return "expired";
  if (!report && !t.insurance_url) return "no_document";
  if (days == null) return "no_expiry";
  return days <= 30 ? "expiring" : "current";
}

// ── Leases ─────────────────────────────────────────────────────────────────
// null when nothing needs deciding. A month-to-month tenant simply rolls over when the term ends.
export function leaseStatus(t, now = new Date()) {
  const days = daysUntil(t.lease_end, now);
  if (days == null || days > 60) return null;
  const rolls = t.lease_end_action === "month_to_month";
  if (days < 0) return rolls ? null : { days, label: `Ended ${fmtDay(t.lease_end)}`, severity: 1, rolls };
  return { days, label: days === 0 ? "Ends today" : `Ends in ${days} ${days === 1 ? "day" : "days"}`, severity: days <= 30 && !rolls ? 1 : 2, rolls };
}

// ── Leasing ────────────────────────────────────────────────────────────────
export const LEASING_STAGES = [["inquiry", "Inquiry"], ["showing_scheduled", "Showing booked"], ["showing_completed", "Showing done"], ["application_received", "Application"],
  ["screening", "Screening"], ["approved", "Approved"], ["lease_sent", "Lease sent"], ["move_in", "Move-in"]];
export const stageLabel = (s) => LEASING_STAGES.find(([k]) => k === s)?.[1] || (s === "vacancy" ? "Vacancy" : s);
export const STALL_DAYS = 5;
export function prospectStep(p, now = new Date()) {
  const showing = daysUntil(p.showing_at, now);
  const idle = Math.floor((now - new Date(p.updated_at || p.created_at)) / DAY);
  if (p.needs_review || !p.unit) return { label: "Match this lead to a unit", severity: 1, tag: "Needs review", stalled: false };
  if (p.stage === "showing_scheduled" && p.showing_at && new Date(p.showing_at) < now) return { label: "Showing time has passed: record how it went", severity: 1, tag: "Follow up", stalled: false };
  if (p.stage === "showing_scheduled" && showing != null) return { label: `Showing ${showing === 0 ? "today" : showing === 1 ? "tomorrow" : fmtDay(p.showing_at)} at ${fmtTime(p.showing_at)}`, severity: showing <= 1 ? 2 : 3, tag: "Showing", stalled: false };
  if (p.stage !== "move_in" && idle >= STALL_DAYS) return { label: `No movement for ${idle} days: follow up`, severity: 2, tag: "Stalled", stalled: true };
  return { label: stageLabel(p.stage), severity: 3, tag: stageLabel(p.stage), stalled: false };
}
export function vacancies(ws) {
  const occupied = new Set(ws.tenants.map((t) => t.unit_id));
  return ws.units.filter((u) => !occupied.has(u.id)).map((unit) => ({ unit, prospects: ws.prospects.filter((p) => p.unit_id === unit.id && p.stage !== "vacancy") }));
}

// ── Owner approvals ────────────────────────────────────────────────────────
export const APPROVAL_KIND = { maintenance_spend: "Maintenance spend", lease_renewal: "Lease renewal", lease_concession: "Lease concession", payment_plan: "Payment plan", fee_waiver: "Fee waiver", other: "Other" };
// Whose move it is: "manager" (the owner asked a question), "owner", "decided" or "closed".
export function approvalTurn(a) {
  if (a.status === "info_requested") return a.manager_response ? "owner" : "manager";
  return a.status === "pending" ? "owner" : a.status === "resolved" ? "closed" : "decided";
}

// ── Needs your attention ───────────────────────────────────────────────────
// severity 0 = now, 1 = today, 2 = soon. Inside a tier, `rank` puts people and safety before paperwork: urgent repairs
// (and messages about them), then waiting tenants, rent and owner questions, then everything else. `errors` names the sources that failed to load: nothing is claimed about them.
export const QUEUE_KINDS = { maintenance: "Maintenance", message: "Messages", rent: "Rent", approval: "Owner", leasing: "Leasing", lease: "Leases", insurance: "Insurance" };
export function buildQueue(ws, { now = new Date(), errors = {} } = {}) {
  const items = [];
  const add = (kind, severity, id, title, detail, tag, label, to, at, rank = 5) => items.push({ id, kind, severity, rank, title, detail, tag, action: { label, to }, at: at || null });
  const urgentTenants = new Set(ws.tickets.filter((t) => !isClosed(t) && isUrgent(t)).map((t) => t.tenant_id));

  for (const t of ws.tickets) {
    const step = ticketStep(t, now);
    if (step.severity === 3) continue;
    // Already with the owner as a request: that request is the one thing to follow, not the ticket as well.
    if (step.tag === "With owner" && ws.approvals.some((a) => a.maintenance_request_id === t.id && ["owner", "manager"].includes(approvalTurn(a)))) continue;
    add("maintenance", step.severity, `ticket-${t.id}`, t.title || "Maintenance request", `${step.label} · ${placeOf(t.unit)}`, step.tag, "Open ticket", `/manager/maintenance/${t.id}`, t.created_at, isUrgent(t) ? 0 : 4);
  }
  for (const th of buildThreads(ws)) {
    if (th.state !== "needs_reply") continue;
    add("message", 1, `msg-${th.tenant.id}`, `Reply to ${th.tenant.name}`, `“${String(th.last.body || "").slice(0, 90)}” · ${placeOf(th.tenant.unit)}`, `Waiting ${waitLabel(th.waitingSince, now)}`, "Reply", `/manager/inbox?tenant=${th.tenant.id}`, th.waitingSince, urgentTenants.has(th.tenant.id) ? 1 : 2);
  }
  for (const r of rentRows(ws, now)) {
    if (!r.exception) continue;
    add("rent", r.status === "failed" || (r.status === "unrecorded" && r.daysPast > 5) ? 1 : 2, `rent-${r.unit.id}`, `${RENT[r.status].label}: ${r.names}`, `${rentDetail(r)} · ${placeOf(r.unit)}`, { failed: "Failed", unrecorded: "Not recorded", partial: "Part received" }[r.status], "Follow up", `/manager/inbox?tenant=${r.household[0].id}`, r.due.toISOString(), 3);
  }
  for (const a of ws.approvals) {
    const to = `/manager/tasks?tab=approvals&request=${a.id}`, turn = approvalTurn(a), due = daysUntil(a.due_date, now);
    if (turn === "manager") add("approval", 1, `appr-${a.id}`, `Owner has a question: ${a.title}`, `${a.resolution_note ? `“${a.resolution_note}” · ` : ""}${a.property.name}`, "Answer owner", "Answer", to, a.updated_at || a.created_at, 3);
    else if (turn === "owner" && due != null && due <= 1) add("approval", due < 0 ? 1 : 2, `appr-${a.id}`, `Owner decision needed: ${a.title}`, `Needed by ${fmtDay(a.due_date)}, still with the owner · ${a.property.name}`, due < 0 ? "Past due" : `Due ${dueLabel(due).toLowerCase()}`, "View request", to, a.created_at);
  }
  for (const p of ws.prospects) {
    const step = prospectStep(p, now);
    if (step.severity < 3 && p.stage !== "vacancy") add("leasing", step.severity, `lead-${p.id}`, p.prospect_name, `${step.label} · ${p.unit ? placeOf(p.unit) : "No unit matched"}`, step.tag, "Open lead", `/manager/leasing?lead=${p.id}`, p.showing_at || p.updated_at);
  }
  if (!errors.prospects) for (const v of vacancies(ws)) {
    if (!v.prospects.length) add("leasing", 2, `vacant-${v.unit.id}`, `${placeOf(v.unit)} is vacant`, "No active prospects", "Vacant", "View unit", `/manager/leasing?unit=${v.unit.id}`, null);
  }
  // Leases are per household, so roommates on one lease are one item.
  const leases = new Map();
  for (const t of ws.tenants) { const s = leaseStatus(t, now); if (s) { const k = `${t.unit_id}-${t.lease_end}`; leases.has(k) ? leases.get(k).people.push(t) : leases.set(k, { s, people: [t] }); } }
  for (const { s, people } of leases.values()) add("lease", s.severity, `lease-${people[0].id}`, `Lease ${s.label.toLowerCase()}: ${namesOf(people)}`, `${s.rolls ? "Set to continue month to month" : "Agree a renewal or move-out"} · ${placeOf(people[0].unit)}`, s.days < 0 ? "Lease ended" : fmtDay(people[0].lease_end), "Open tenant", `/manager/portfolio?tenant=${people[0].id}`, people[0].lease_end);
  // Raise expiring policies and resident submissions that need staff review.
  for (const t of ws.tenants) {
    const s = insuranceStatus(t, now);
    const expiresOn = t.insuranceReport?.verified_expires_on || t.insurance_expires;
    if (s === "expired" || s === "expiring") add("insurance", 2, `ins-${t.id}`, `Renters insurance ${s === "expired" ? "expired" : "expires soon"}: ${t.name}`, `${INSURANCE[s].note(t)} · ${placeOf(t.unit)}`, fmtDay(expiresOn), "Request proof", `/manager/inbox?tenant=${t.id}`, expiresOn);
    if (s === "pending" || s === "follow_up") add("insurance", 2, `ins-${t.id}`, INSURANCE[s].label + ": " + t.name, `${INSURANCE[s].note(t)} · ${placeOf(t.unit)}`, INSURANCE[s].label, s === "pending" ? "Review proof" : "Open tenant", `/manager/portfolio?tenant=${t.id}`, t.insuranceReport.created_at);
  }

  const kindRank = Object.keys(QUEUE_KINDS);
  return items.sort((a, b) => a.severity - b.severity || a.rank - b.rank || kindRank.indexOf(a.kind) - kindRank.indexOf(b.kind) || String(a.at || "9").localeCompare(String(b.at || "9")));
}

// ── Coming up: dated commitments from the records, overdue first ──────────
export function buildAgenda(ws, { now = new Date(), days = 14 } = {}) {
  const out = [];
  const add = (id, at, title, detail, to, timed) => { const d = daysUntil(at, now); if (d != null && d <= days) out.push({ id, at, days: d, title, detail, to, time: timed ? fmtTime(at) : "" }); };
  for (const t of ws.tickets) if (!isClosed(t) && t.status !== "pending_review") add(`v-${t.id}`, t.scheduled_date, `${t.vendor_name || "Vendor"} visit`, `${t.title} · ${placeOf(t.unit)}`, `/manager/maintenance/${t.id}`);
  for (const p of ws.prospects) if (p.stage === "showing_scheduled") add(`s-${p.id}`, p.showing_at, `Showing: ${p.prospect_name}`, p.unit ? placeOf(p.unit) : "No unit matched", `/manager/leasing?lead=${p.id}`, true);
  for (const a of ws.approvals) if (["owner", "manager"].includes(approvalTurn(a))) add(`a-${a.id}`, a.due_date, a.title, `${approvalTurn(a) === "manager" ? "Your answer needed" : "Owner decision"} · ${a.property.name}`, `/manager/tasks?tab=approvals&request=${a.id}`);
  for (const i of ws.inspections) if (i.status === "awaiting_tenant" && daysUntil(i.inspection_date, now) >= 0) add(`i-${i.id}`, i.inspection_date, "Inspection", `${i.tenant.name} · ${placeOf(i.tenant.unit)}`, "/manager/maintenance?tab=inspections");
  return out.sort((a, b) => a.days - b.days || String(a.at).localeCompare(String(b.at)));
}

// ── Portfolio summary ──────────────────────────────────────────────────────
export function buildSummary(ws, { now = new Date() } = {}) {
  const vacant = vacancies(ws), all = rentRows(ws, now), rent = all.filter((r) => r.rentCents > 0);
  const expected = rent.reduce((s, r) => s + r.rentCents, 0), collected = rent.reduce((s, r) => s + Math.min(r.paidCents, r.rentCents), 0);
  return {
    units: ws.units.length, occupied: ws.units.length - vacant.length, vacant: vacant.length,
    occupancyPct: ws.units.length ? Math.round(((ws.units.length - vacant.length) / ws.units.length) * 100) : null,
    expected, collected, processing: rent.reduce((s, r) => s + Math.min(r.processingCents, Math.max(0, r.rentCents - r.paidCents)), 0),
    // Rounded down, so 100% only ever means every household's full rent is recorded.
    collectedPct: expected ? Math.floor((collected / expected) * 100) : null, rentExceptions: rent.filter((r) => r.exception).length,
    noRentOnFile: all.length - rent.length,   // left out of the totals: say so wherever the totals are shown
  };
}
// Open exceptions for one property or unit set (Portfolio): how many queue items point at it.
export function exceptionsFor(raw, propertyId, opts) { return buildQueue(buildWorkspace(raw, [propertyId]), opts); }
