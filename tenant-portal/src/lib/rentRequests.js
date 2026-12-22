// Rent requests: every posted charge (what was asked for, what has been applied to it, what is still open).
// All amounts come from the receivables ledger (a2_open_charges, integer cents). Nothing is inferred from rent on file.
import { paymentCents } from "./accounting.js";
import { pendingByObligation } from "./tenantFinancials.js";

const isRent = (category) => String(category || "").trim().toLowerCase() === "rent";
const monthOf = (date) => String(date || "").slice(0, 7);

export function addMonths(month, n) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export function monthLabel(month) {
  return new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
// A date-only value ("2027-01-01") as "Jan 2027". new Date(value) reads it as UTC midnight, which is the month before
// in US time zones.
export function shortMonth(date) {
  return date ? new Date(`${String(date).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : "—";
}

// The month to open on. From the 15th, next month's rent is the one to watch; anything still past due is flagged separately.
export function focusMonth(today) {
  return Number(today.slice(8, 10)) >= 15 ? addMonths(monthOf(today), 1) : monthOf(today);
}

// A recurring charge that has finished. It no longer bills, so it is not part of the monthly total.
export const scheduleEnded = (charge, today) => Boolean(charge?.end_date && String(charge.end_date).slice(0, 10) < today);

export const REQUEST_STATUS = Object.freeze({
  past_due:   { label: "Past due",    tone: "red" },
  partial:    { label: "Partly paid", tone: "amber" },
  processing: { label: "Processing",  tone: "blue" },
  upcoming:   { label: "Upcoming",    tone: "muted" },
  due:        { label: "Due today",   tone: "amber" },
  paid:       { label: "Paid",        tone: "green" },
});

// results: [{ tenant, rows }] with one a2_open_charges result per active tenant. Co-tenants of a lease each return the
// lease's shared charge: it is one request, listed once with every member's name.
export function buildRequests(results, { units = [], leaseByTenant, payments = [], today }) {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const byCharge = new Map();
  for (const { tenant, rows } of results) {
    for (const r of rows || []) {
      const found = byCharge.get(r.charge_id);
      if (found) { found.members.push(tenant); continue; }
      byCharge.set(r.charge_id, {
        id: r.charge_id, category: r.category, dueDate: String(r.due_date).slice(0, 10), month: monthOf(r.due_date), memo: r.memo || "",
        amountCents: Number(r.amount_cents), appliedCents: Number(r.applied_cents), openCents: Number(r.open_cents),
        processingCents: 0, members: [tenant],
        unitId: tenant.unit_id || null, unitNumber: unitById.get(tenant.unit_id)?.unit_number ?? "",
        payerKey: leaseByTenant?.get(tenant.id) || `tenant:${tenant.id}`,
      });
    }
  }
  const requests = [...byCharge.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  // Bank payments still clearing cover the oldest open rent first, as they will once they settle.
  const pending = pendingByObligation(payments.filter((p) => isRent(p.category || "Rent") && paymentCents(p) > 0));
  for (const r of requests) {
    r.members.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    if (isRent(r.category) && r.openCents > 0) {
      const left = pending.get(r.payerKey) || 0;
      r.processingCents = Math.min(left, r.openCents);
      pending.set(r.payerKey, left - r.processingCents);
    }
    r.status = r.openCents <= 0 ? "paid"
      : r.processingCents >= r.openCents ? "processing"
      : r.dueDate < today ? "past_due"
      : r.appliedCents > 0 ? "partial"
      : r.dueDate === today ? "due" : "upcoming";
  }
  return requests;
}

// What a rent request is made of ("Base rent $1,425 + parking $50"), from the unit's rent schedule. Shown only when the
// amounts agree: a past month billed at another amount had a different make-up.
export function rentBreakdown(request, { schedules, tenants }) {
  if (!isRent(request.category)) return "";
  const unitOf = new Map(tenants.map((t) => [t.id, t.unit_id]));
  return schedules.find((s) => s.note && isRent(s.category) && unitOf.get(s.tenant_id) === request.unitId
    && Math.round(Number(s.amount) * 100) === request.amountCents)?.note || "";
}

const unitOrder = (a, b) => String(a.unitNumber).localeCompare(String(b.unitNumber), "en", { numeric: true });
export const SORTS = {
  unit:   { label: "Unit",              by: (a, b) => unitOrder(a, b) || a.dueDate.localeCompare(b.dueDate) },
  newest: { label: "Due date, newest",  by: (a, b) => b.dueDate.localeCompare(a.dueDate) || unitOrder(a, b) },
  oldest: { label: "Due date, oldest",  by: (a, b) => a.dueDate.localeCompare(b.dueDate) || unitOrder(a, b) },
  open:   { label: "Most owed",         by: (a, b) => b.openCents - a.openCents || unitOrder(a, b) },
};

// Everything except status, so the status buttons can show how many each would list.
export function filterRequests(requests, { month = "all", category = "all", tenantId = "all", search = "" } = {}) {
  const q = search.trim().toLowerCase().replace(/^unit\s+/, "");
  return requests.filter((r) =>
    (month === "all" || r.month === month) &&
    (category === "all" || r.category === category) &&
    (tenantId === "all" || r.members.some((t) => t.id === tenantId)) &&
    (!q || String(r.unitNumber).toLowerCase() === q || r.members.some((t) => (t.name || "").toLowerCase().includes(q))));
}

// "unpaid" groups everything with money still to come in that isn't already clearing.
export const matchesStatus = (r, status) =>
  status === "all" || (status === "unpaid" ? r.openCents > 0 && r.status !== "processing" : r.status === status);

export function requestTotals(requests) {
  return requests.reduce((t, r) => ({
    requested: t.requested + r.amountCents, paid: t.paid + r.appliedCents,
    processing: t.processing + r.processingCents, open: t.open + r.openCents - r.processingCents,
  }), { requested: 0, paid: 0, processing: 0, open: 0 });
}

// Occupied units with no rent request for a month: the ones that would silently not be billed.
export function unitsWithoutRent(requests, { tenants, units, month }) {
  const billed = new Set(requests.filter((r) => r.month === month && isRent(r.category)).map((r) => r.unitId));
  const occupied = new Set(tenants.map((t) => t.unit_id).filter(Boolean));
  return units.filter((u) => occupied.has(u.id) && !billed.has(u.id)).map((u) => u.unit_number)
    .sort((a, b) => String(a).localeCompare(String(b), "en", { numeric: true }));
}

// One read per active tenant; the ledger decides what each charge has received. Looks a year ahead so charges already
// posted for coming months are included. Throws on the first failure: a partial list would hide an unpaid unit.
export async function fetchRequests(client, { tenants, today, ...context }) {
  // A year ahead lists every posted charge, but it also spends credits set aside for a later month (rent paid ahead) on
  // the oldest open one. So this month's and next month's charges use the ledger as it will stand at the end of next month.
  const endOfNext = new Date(Date.parse(`${addMonths(monthOf(today), 2)}-01T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
  const [all, near] = await Promise.all([fetchCharges(client, { tenants, today }), fetchCharges(client, { tenants, today, asOf: endOfNext })]);
  const exact = new Map(near.flatMap((r) => r.rows).map((r) => [r.charge_id, r]));
  return buildRequests(all.map(({ tenant, rows }) => ({ tenant, rows: rows.map((r) => exact.get(r.charge_id) || r) })), { ...context, today });
}
export async function fetchCharges(client, { tenants, today, asOf = `${addMonths(monthOf(today), 12)}-01` }) {
  return Promise.all(tenants.map(async (tenant) => {
    const { data, error } = await client.rpc("a2_open_charges", { p_tenant: tenant.id, p_as_of: asOf });
    if (error) throw new Error(error.message);
    return { tenant, rows: data || [] };
  }));
}
