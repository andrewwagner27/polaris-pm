import { currentLeaseByTenant } from "./leaseConversation.js";
import { getLedgerVersion, getRentDueVersion } from "./tenantFinancialCache.js";
// src/lib/tenantFinancials.js
// What the tenant Home dashboard shows about money. Pure helpers plus one read-only fetch; no writes.
//
// Three separate concepts, never substituted for one another:
//   1. Base rent on file   — units.rent_amount. Shown only as rent, never as an amount owed.
//   2. Recurring charges   — active recurring_charges rows (rent, parking, storage, pets…): the
//                            scheduled monthly charges. Not an amount currently owed.
//   3. Balance due         — posted charges minus payments, credits and adjustments, from the
//                            authoritative receivables ledger (a2_tenant_ledger, integer cents).
//                            When receivables are inactive, the ledger can't be read, or it has no
//                            posted activity, the balance is "unavailable": no rent or charge total is
//                            ever shown in its place.
//
// Evidence for a balance (including $0): the ledger returned at least one posted row. a2_tenant_ledger
// returns rows only for a tenant it recognises and the caller may see, once receivables are active, so a
// non-empty result establishes all three. An EMPTY result is ambiguous (unknown tenant, no access, not yet
// set up, missing opening balance, or genuinely no activity) and is never shown as $0. The tenant cannot
// read the landlord-only opening-balance confirmations, so a "confirmed zero" with no rows stays unavailable.
//
// ledger_entries is not read: nothing posts to it yet, and it is not the receivables source of truth.
// Legacy payments rows are shown only as records with their own status; they never produce a balance.

import { paymentCents } from "./accounting.js";
import { GRACE_DAY } from "./paymentTiming.js";

// ── Recurring charges ──────────────────────────────────────────────────────

const isActiveCharge = (c) => c && c.active !== false && (c.status == null || String(c.status).toLowerCase() === "active");

// Integer cents for one recurring charge: amount (dollars) when set, else amount_cents. null if neither.
export function chargeCents(c) {
  if (c?.amount != null && c.amount !== "" && Number.isFinite(Number(c.amount))) return Math.round(Number(c.amount) * 100);
  if (c?.amount_cents != null && Number.isFinite(Number(c.amount_cents))) return Math.round(Number(c.amount_cents));
  return null;
}

// Rent-category charges are listed as rent; everything else is an additional recurring charge.
// The category is taken as recorded; nothing is inferred to be rent.
export const isRentCharge = (c) => String(c?.category || "").trim().toLowerCase() === "rent";

export function monthlyChargesSummary(charges) {
  const items = (charges || []).filter(isActiveCharge).map((c) => {
    const cents = chargeCents(c);
    return {
      id: c.id ?? null,
      label: String(c.category || "").trim() || "Recurring charge",
      note: c.note ? String(c.note) : "",
      cents,
      isRent: isRentCharge(c),
      startDate: c.start_date || null,
    };
  });
  // Rent first, then the rest in their recorded order.
  const ordered = [...items.filter((i) => i.isRent), ...items.filter((i) => !i.isRent)];
  const totalCents = ordered.reduce((s, i) => s + (i.cents ?? 0), 0);
  return { items: ordered, totalCents, hasCharges: ordered.length > 0, missingAmounts: ordered.some((i) => i.cents == null) };
}

// ── Balance due ────────────────────────────────────────────────────────────

// statusResult / ledgerResult are Supabase responses: { data, error }.
// reasons: "error" | "receivables_inactive" | "no_activity".
export function resolveBalance({ statusResult, ledgerResult }) {
  if (!statusResult || statusResult.error || !statusResult.data) return { state: "unavailable", reason: "error" };
  if (statusResult.data.active !== true) return { state: "unavailable", reason: "receivables_inactive" };
  if (!ledgerResult || ledgerResult.error || !Array.isArray(ledgerResult.data)) return { state: "unavailable", reason: "error" };
  const rows = ledgerResult.data;
  if (!rows.length) return { state: "unavailable", reason: "no_activity" };   // ambiguous: never a confirmed $0
  const last = rows[rows.length - 1]?.balance_cents;
  if (last == null || last === "" || !Number.isFinite(Number(last))) return { state: "unavailable", reason: "error" };
  return { state: "available", cents: Math.round(Number(last)) };
}

// Read-only: a2_status, then (only if receivables are active) the caller's own a2_tenant_ledger.
// Returns { mode, balance, rows }: mode "ledger" when the ledger was read, "legacy" when receivables
// are inactive, "error" when the status or ledger couldn't be read. rows are the ledger rows (ledger mode
// only). Home and Activity both use this, so they always show the same balance. Never throws.
export function fetchTenantLedger(client) {
  return shared(client, `ledger:${getLedgerVersion()}`, () => readTenantLedger(client));
}

// Everything Pay Rent collects: rent plus late fees and other charges due. payable_cents alone is rent only.
export function totalPayableCents(due) {
  return Number(due?.total_payable_cents ?? due?.payable_cents) || 0;
}

// What Pay Rent would charge (a2_pay_rent_due) → { data, error }.
export function fetchRentDue(client, tenantId) {
  return shared(client, `due:${tenantId}:${getRentDueVersion()}`, async () => client.rpc("a2_pay_rent_due", { p_tenant: tenantId }));
}

// Screens that ask while the same read is already on its way share it. The cache version is part of the key, so a
// read that began before a payment or a sign-out is never handed to anyone asking afterwards.
const reading = new WeakMap();
function shared(client, key, start) {
  if (!reading.has(client)) reading.set(client, new Map());
  const open = reading.get(client);
  if (!open.has(key)) open.set(key, start().finally(() => open.delete(key)));
  return open.get(key);
}

async function readTenantLedger(client) {
  try {
    const statusResult = await client.rpc("a2_status");
    if (statusResult?.error || !statusResult?.data) return { mode: "error", balance: resolveBalance({ statusResult }), rows: [] };
    if (statusResult.data.active !== true) return { mode: "legacy", balance: resolveBalance({ statusResult }), rows: [] };
    const ledgerResult = await client.rpc("a2_tenant_ledger", { p_tenant: null });
    const balance = resolveBalance({ statusResult, ledgerResult });
    if (ledgerResult?.error || !Array.isArray(ledgerResult?.data)) return { mode: "error", balance, rows: [] };
    return { mode: "ledger", balance, rows: ledgerResult.data };
  } catch {
    return { mode: "error", balance: { state: "unavailable", reason: "error" }, rows: [] };
  }
}

export async function fetchTenantBalance(client) {
  return (await fetchTenantLedger(client)).balance;
}

// ── Legacy payment records (receivables inactive) ─────────────────────────
// Shown as records only. "received" is true only for status "paid" (any case) that isn't voided; every
// other status — Unpaid, pending, failed, refunded, unknown — is not money received.
const STATUS_TEXT = {
  paid: "Paid", unpaid: "Unpaid — not received", pending: "Processing — not yet received",
  processing: "Processing — not yet received", failed: "Failed — not received", refunded: "Refunded",
  canceled: "Canceled — not received", cancelled: "Canceled — not received",
};
export function paymentRecordStatus(p) {
  if (p?.voided_at) return { label: "Voided — not received", received: false };
  const s = String(p?.status ?? "").trim().toLowerCase();
  if (s === "paid") return { label: "Paid", received: true };
  return { label: STATUS_TEXT[s] || (s ? `${p.status} — not confirmed received` : "Status unknown — not confirmed received"), received: false };
}

export function paymentRecordsView(payments) {
  return (payments || []).map((p) => {
    const st = paymentRecordStatus(p);
    const cents = paymentCents(p);
    return {
      id: p.id,
      date: p.paid_at || p.created_at || null,
      description: ["Payment record", p.category, p.source || p.method].filter(Boolean).join(" · "),
      cents: Number.isFinite(cents) ? cents : null,
      statusLabel: st.label,
      received: st.received,
    };
  }).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

export const formatCents = (cents) =>
  `$${(Math.abs(Number(cents)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// What the Balance Due card says. tone: "neutral" | "due" | "clear".
export function balancePresentation(balance) {
  if (!balance || balance.state === "loading") return { amountText: "…", detail: "Loading your balance…", tone: "neutral", available: false };
  if (balance.state !== "available") {
    if (balance.reason === "no_activity") {
      return { amountText: "Balance unavailable — no posted activity yet", detail: "Contact management to confirm what you owe.", tone: "neutral", available: false };
    }
    return {
      amountText: "Balance unavailable",
      detail: balance.reason === "receivables_inactive"
        ? "Your account balance isn't available online yet. Contact management to confirm what you owe."
        : "We couldn't load your balance right now. Refresh the page, or contact management to confirm what you owe.",
      tone: "neutral",
      available: false,
    };
  }
  const c = balance.cents;
  if (c > 0) return { amountText: formatCents(c), detail: "Amount due", tone: "due", available: true };
  if (c < 0) return { amountText: formatCents(c), detail: "Credit on account", tone: "clear", available: true };
  return { amountText: formatCents(0), detail: "Account current", tone: "clear", available: true };
}

// Which Home rent card to show. `balance` is the resolveBalance() result ({ state, cents }); `due` is the
// a2_pay_rent_due result (undefined while loading, null if it failed). The amount owed comes from
// balance.cents: balancePresentation() only carries display text, so it must not be used for the comparison.
// → "loading" | "processing" | "verified_due" | "open_early" | "paid_up" | "unavailable" (never implies $0).
// "open_early": rent opens for payment 10 days before it is due, while today's balance is still $0. Without it, Home
// said "You're paid up" and offered no way to pay the rent that Pay Rent was already showing.
export function rentCardState(balance, due) {
  if (!balance || balance.state === "loading" || due === undefined) return "loading";
  const pendingCents = due?.ledger_active ? Number(due.pending_cents) || 0 : 0;
  if (pendingCents > 0) return "processing";
  if (balance.state !== "available" || !Number.isFinite(balance.cents)) return "unavailable";
  if (balance.cents > 0) return "verified_due";
  return due?.ledger_active && Number(due.payable_cents) > 0 ? "open_early" : "paid_up";
}

// The due date under an unpaid balance on Home: the oldest unpaid rent, not the next month's (F-10).
// today: "YYYY-MM-DD" in New York. → null when no rent is open.
export function dueDateNote(due, today) {
  const line = [...(due?.rent_lines || [])].filter((l) => l?.due_date).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
  if (!due?.ledger_active || !line) return null;
  const on = (d) => new Date(`${d}T12:00:00Z`), long = (d) => on(d).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const month = on(line.due_date).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  const last = new Date(on(line.due_date).getTime() + (GRACE_DAY - 1) * 864e5).toISOString().slice(0, 10);
  if (today < line.due_date) return { text: `${month} rent is due ${long(line.due_date)}.`, state: "upcoming" };
  if (today > last || line.past_due) return { text: `${month} rent is past due. It was due ${long(line.due_date)}.`, state: "past_due" };
  const fee = line.due_date.endsWith("-01") ? ` Pay by ${long(last)} to avoid a $50 late fee.` : "";
  return { text: `${month} rent ${today === line.due_date ? "is due today" : `was due ${long(line.due_date)}`}.${fee}`, state: "due" };
}

// What the Activity balance card adds while a payment is in flight. `due` is the a2_pay_rent_due result
// (the figures Home and Pay Rent use). The posted balance doesn't drop until the payment settles, so without
// this the same tenant sees "Processing — nothing more due" on Home and "$1,500 Amount due" on Activity.
// → null (nothing in flight / no ledger) | { text, covered } where covered = nothing more is payable.
export function processingNote(due) {
  if (!due?.ledger_active) return null;
  const pending = Number(due.pending_cents) || 0;
  if (pending <= 0) return null;
  // Everything still payable, late fees included (payable_cents is rent alone): a rent payment processing must not
  // read "nothing more due" while a late fee is still open.
  const payable = Math.max(0, totalPayableCents(due));
  return payable === 0
    ? { text: `${formatCents(pending)} payment processing — nothing more due right now. Your balance updates when it settles.`, covered: true }
    : { text: `${formatCents(pending)} payment processing · ${formatCents(payable)} still due.`, covered: false };
}

// ── Per-lease authoritative summary (get_lease_financial_summary RPC) ────────
// Wraps the SECURITY DEFINER RPC that returns a complete financial snapshot for one lease.
// Falls back to null gracefully if the RPC doesn't exist yet (migration not yet applied).
// leaseId: uuid string. asOf: ISO date string or null.
// Returns the jsonb object from the RPC, or null on any error.
export async function fetchLeaseFinancialSummary(client, leaseId, asOf = null) {
  if (!leaseId) return null;
  try {
    const r = await client.rpc("get_lease_financial_summary", { p_lease_id: leaseId, p_as_of: asOf ?? null });
    if (r?.error) {
      if (r.error.code === "PGRST202" || r.error.message?.includes("function") || r.error.message?.includes("does not exist")) {
        // Migration not yet applied — silent fallback
        return null;
      }
      console.warn("[fetchLeaseFinancialSummary] RPC error:", r.error.message);
      return null;
    }
    return r?.data ?? null;
  } catch {
    return null;
  }
}

// ── Landlord views: each tenant's standing ─────────────────────────────────
// Lease defines base rent; recurring charges define billing; ONLY the receivables ledger defines what is owed.
// Landlord screens (dashboard and reports rent rolls, properties roster, tenant list, tenant detail) previously showed
// a unit's rent as "overdue" whenever no paid payment record existed — e.g. "-$1 Amount overdue" for a brand-new
// dummy tenant with no charges. They now use this: a balance appears only from a2_tenant_balances while receivables
// are active; otherwise the tenant is "Not tracked" with the reason. Rent is never shown as an amount owed.

// → { mode: "ledger" | "inactive" | "error", byTenant: Map(tenantId → balance cents), coTenantIds: Set, leaseByTenant: Map(tenantId → leaseId) }. Never throws.
//
// leaseByTenant is ALWAYS authoritative: it merges contractual membership from lease_tenants
// with financial rows from a2_tenant_balances. A tenant with zero balance or no A2 activity
// is still present in leaseByTenant — their contractual relationship never depends on financial
// activity. A2 data takes precedence when both sources have an entry for the same tenant
// (A2 reflects the actual balance context); contractual data fills gaps (fully-paid, future,
// or zero-activity leases).
export async function fetchLandlordBalances(client, { asOf } = {}) {
  const none = async (mode) => {
    const ctx = await fetchLeaseContext(client);
    return { mode, byTenant: new Map(), ...ctx };
  };
  try {
    const st = await client.rpc("a2_status");
    if (st?.error || !st?.data) return none("error");
    if (st.data.active !== true) return none("inactive");
    const r = await client.rpc("a2_tenant_balances", { p_as_of: asOf ?? null, p_scope: "portfolio", p_scope_id: null });
    if (r?.error || !Array.isArray(r?.data)) return none("error");

    const byTenant = new Map();
    const a2LeaseByTenant = new Map(); // from A2 (tenants with posted financial activity)
    for (const row of r.data) {
      const c = row?.balance_cents;
      if (!row?.tenant_id || c == null || c === "" || !Number.isFinite(Number(c))) continue;
      byTenant.set(row.tenant_id, (byTenant.get(row.tenant_id) || 0) + Math.round(Number(c)));
      if (row.lease_id) a2LeaseByTenant.set(row.tenant_id, row.lease_id);
    }

    // Authoritative contractual lease context — covers tenants with zero balance or no A2 rows.
    const { leaseByTenant: contractualLBT, coTenantIds: contractualCo } = await fetchLeaseContext(client);

    // Merge: A2 wins when both sources have an entry; contractual fills the rest.
    const leaseByTenant = new Map([...contractualLBT, ...a2LeaseByTenant]);

    // Recompute coTenantIds from the merged map so the set is consistent.
    const perLease = new Map();
    for (const [tenantId, leaseId] of leaseByTenant) {
      if (!perLease.has(leaseId)) perLease.set(leaseId, []);
      perLease.get(leaseId).push(tenantId);
    }
    const coTenantIds = new Set();
    for (const tenants of perLease.values()) {
      if (tenants.length > 1) for (let i = 1; i < tenants.length; i++) coTenantIds.add(tenants[i]);
    }

    // Also carry through any contractual co-tenants not yet represented in merged map.
    for (const id of contractualCo) coTenantIds.add(id);

    return { mode: "ledger", byTenant, coTenantIds, leaseByTenant };
  } catch {
    return none("error");
  }
}

// ── Authoritative lease membership from lease_tenants ─────────────────────────
// Queries leases + lease_tenants directly — the contractual source of truth.
// A2 activity (balances, charges, payments) is NOT required; a fully-paid lease,
// a zero-activity lease, or a future lease all have contractual membership here.
//
// Returns { leaseByTenant: Map(tenantId→leaseId), coTenantIds: Set(tenantId) }.
// When a tenant has multiple leases over time, the most authoritative is chosen:
//   active > pending > expired, then by most recent start_date.
// Never throws. Falls back to empty maps on error.
export async function fetchLeaseContext(client) {
  const STATUS_RANK = { active: 3, pending: 2, expired: 1 };
  try {
    const r = await client
      .from("lease_tenants")
      // leases(*): the documented schema (20261201000000) has no status column; selecting it by name made this
      // query fail (400) and the landlord screens lose contractual co-tenant grouping.
      .select("tenant_id, lease_id, leases(*)");
    if (r.error || !Array.isArray(r.data)) return { leaseByTenant: new Map(), coTenantIds: new Set() };

    let leaseByTenant;
    if (r.data.some((row) => row?.leases?.status != null)) {
      // Schemas with a lease status: active > pending > expired, then most recent start_date.
      const best = new Map();
      for (const row of r.data) {
        if (!row.tenant_id || !row.lease_id || !row.leases) continue;
        const rank = STATUS_RANK[row.leases.status] || 0;
        const start = row.leases.start_date || "";
        const existing = best.get(row.tenant_id);
        if (!existing || rank > existing.rank || (rank === existing.rank && start > existing.start)) {
          best.set(row.tenant_id, { leaseId: row.lease_id, rank, start });
        }
      }
      leaseByTenant = new Map([...best.entries()].map(([tid, v]) => [tid, v.leaseId]));
    } else {
      // Dates only: the applicable lease (newest started; else earliest upcoming), as in lease_current_for_tenant().
      leaseByTenant = currentLeaseByTenant(r.data);
    }

    // Co-tenants: tenants sharing a lease (all after the first per lease are secondary).
    const perLease = new Map();
    for (const [tenantId, leaseId] of leaseByTenant) {
      if (!perLease.has(leaseId)) perLease.set(leaseId, []);
      perLease.get(leaseId).push(tenantId);
    }
    const coTenantIds = new Set();
    for (const tenants of perLease.values()) {
      if (tenants.length > 1) for (let i = 1; i < tenants.length; i++) coTenantIds.add(tenants[i]);
    }

    return { leaseByTenant, coTenantIds };
  } catch {
    return { leaseByTenant: new Map(), coTenantIds: new Set() };
  }
}

// Fetches all tenants on a lease from lease_tenants — the contractual source of membership.
// Use this instead of inferring membership from a2_tenant_balances: a lease with zero balance
// or no posted charges still has members; a fully paid lease still has a history to show.
// Returns array of { id, name } or empty array on error. Never throws.
export async function fetchLeaseMembers(client, leaseId) {
  if (!leaseId) return [];
  try {
    const r = await client
      .from("lease_tenants")
      .select("tenant_id, tenants(id, name)")
      .eq("lease_id", leaseId);
    if (r.error || !Array.isArray(r.data)) return [];
    return r.data.map((row) => ({ id: row.tenant_id, name: row.tenants?.name || "" })).filter((m) => m.id);
  } catch {
    return [];
  }
}

const localDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

// status: "vacant" | "archived" | "owes" | "current" | "credit" | "upcoming" | "untracked"
// cents: ledger balance (positive = owed, negative = credit) or null when there is no ledger balance.
// reason (untracked/upcoming): "receivables_inactive" | "error" | "no_activity".
export function rentStanding(tenant, balances, { today = new Date() } = {}) {
  if (!tenant) return { status: "vacant", cents: null };
  if (tenant.archived) return { status: "archived", cents: null };
  const start = localDate(tenant.lease_start);
  const upcoming = Boolean(start && start.getTime() > today.getTime());
  const mode = balances?.mode;
  if (mode !== "ledger") {
    return { status: upcoming ? "upcoming" : "untracked", cents: null, reason: mode === "inactive" ? "receivables_inactive" : "error" };
  }
  if (!balances.byTenant?.has(tenant.id)) {
    if (upcoming) return { status: "upcoming", cents: null };
    // The ledger lists only tenants who owe money or hold a credit. A tenant on a lease the ledger covers
    // (lease charges fan out to every lease member) who is not listed owes nothing: paid up.
    if (balances.leaseByTenant?.has(tenant.id)) return { status: "current", cents: 0 };
    return { status: "untracked", cents: null, reason: "no_activity" };
  }
  const cents = balances.byTenant.get(tenant.id);
  return { status: cents > 0 ? "owes" : cents < 0 ? "credit" : "current", cents };
}

export const STANDING = Object.freeze({
  owes:       { label: "Balance due",    tone: "red" },
  processing: { label: "Processing",     tone: "muted" },
  current:    { label: "Paid up",        tone: "green" },
  credit:     { label: "Credit",         tone: "green" },
  untracked:  { label: "Not tracked",    tone: "muted" },
  upcoming:   { label: "Lease upcoming", tone: "muted" },
  vacant:     { label: "Vacant",         tone: "muted" },
  archived:   { label: "Past tenant",    tone: "muted" },
});

// In-flight (pending, not voided) payments keyed by the obligation they pay: the payment's own lease_id, or —
// for a payment with no lease (a tenant who isn't on a lease record) — "tenant:<id>". A payment is never mapped
// to a lease through the tenant (that fallback could attach it to the wrong lease after a lease change).
export function pendingByObligation(payments) {
  const m = new Map();
  for (const p of payments || []) {
    if (String(p?.status || "").toLowerCase() !== "pending" || p.voided_at) continue;
    const key = p.lease_id || (p.tenant_id ? `tenant:${p.tenant_id}` : null);
    if (key) m.set(key, (m.get(key) || 0) + paymentCents(p));
  }
  return m;
}

// The pending amount that applies to a tenant's balance: their lease's, or (no lease) their own.
export function pendingCentsFor(tenantId, leaseId, pendingByLease) {
  if (!pendingByLease) return 0;
  return (leaseId ? pendingByLease.get(leaseId) : pendingByLease.get(`tenant:${tenantId}`)) || 0;
}

// Like rentStanding but returns "processing" when pending ACH fully covers the outstanding balance.
// Use for rent roll display, owing count, and attention logic.
export function effectiveStanding(tenant, balances, { pendingByLease, leaseByTenant, today } = {}) {
  const raw = rentStanding(tenant, balances, { today: today || new Date() });
  if (raw.status === "owes") {
    const leaseId = leaseByTenant?.get(tenant.id);
    const pendingCents = pendingCentsFor(tenant.id, leaseId, pendingByLease);
    if (pendingCents >= raw.cents) {
      return { ...raw, status: "processing", pendingCents };
    }
  }
  return raw;
}

const REASON_TEXT = {
  receivables_inactive: "Receivables aren't active yet, so balances aren't tracked online. Confirm amounts outside Modus.",
  no_activity: "No posted charges or payments in the receivables ledger for this tenant.",
  error: "The balance couldn't be loaded. Try again, or check Receivables.",
};

// What a balance cell/card shows. amountText is null when there is no ledger balance (never "$0" in that case).
export function standingDisplay(s) {
  const cfg = STANDING[s?.status] || STANDING.untracked;
  const usd = (c) => `$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (s && Number.isFinite(s.cents)) {
    let amountText;
    if (s.status === "processing" && s.cents > 0) {
      const remaining = Math.max(0, s.cents - (s.pendingCents ?? 0));
      amountText = remaining === 0
        ? `${usd(s.cents)} processing`
        : `${usd(remaining)} remaining · ${usd(s.pendingCents)} processing`;
    } else {
      amountText = s.cents > 0 ? `${usd(s.cents)} due` : s.cents < 0 ? `${usd(s.cents)} credit` : "Paid up";
    }
    return { label: cfg.label, tone: cfg.tone, amountText, note: "From the receivables ledger." };
  }
  return { label: cfg.label, tone: cfg.tone, amountText: null, note: s?.reason ? REASON_TEXT[s.reason] : "" };
}

// Sum of ledger balances owed (cents) across standings; null when no standing has a ledger balance.
export function totalOwedCents(standings) {
  const owed = (standings || []).filter((s) => Number.isFinite(s?.cents));
  return owed.length ? owed.reduce((sum, s) => sum + Math.max(0, s.cents), 0) : null;
}
