// The figures behind the Reports page. Pure functions: rows in, one report "table" out. The screen, the CSV and the PDF
// are all drawn from that same table, so an export can't disagree with what is shown. Money is integer cents.
import { centsToDecimal, fmtCents, isCollected, toCSV } from "./accounting.js";
import { categoryLabel, resolvedOn } from "./maintenanceView.js";
import { linkedBank } from "./portalStatus.js";
import { addMonths, scheduleEnded } from "./rentRequests.js";
import { dateOnly, displayName } from "./tenantDisplay.js";

const DAY = 864e5;
const cents = (dollars) => Math.round(Number(dollars || 0) * 100);
const sum = (rows, key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
export const byUnit = (a, b) => String(a.property || "").localeCompare(String(b.property || "")) || String(a.unit).localeCompare(String(b.unit), "en", { numeric: true });
export const daysBetween = (from, to) => Math.round((dateOnly(to) - dateOnly(from)) / DAY);
export const fmtDay = (d) => (d ? dateOnly(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const households = (members) => members.map((t) => displayName(t.name)).filter(Boolean).sort().join(" & ");

// ── Columns, cells and exports ──────────────────────────────────────────────
// column: { key, label, type: text | money | int | pct | date | status | unit }. A status cell's colour is row[`${key}Tone`].
export const RIGHT = new Set(["money", "int", "pct"]);
export function cellText(column, row) {
  const v = row[column.key];
  if (v === null || v === undefined || v === "") return "—";
  if (column.type === "money") return fmtCents(v);
  if (column.type === "pct") return `${v.toFixed(1)}%`;
  if (column.type === "date") return fmtDay(v);
  return String(v);
}
function csvValue(column, row) {
  const v = row[column.key];
  if (v === null || v === undefined) return "";
  if (column.type === "money") return centsToDecimal(v);
  if (column.type === "pct") return v.toFixed(1);
  if (column.type === "date") return String(v).slice(0, 10);
  // Names and emails are typed by other people: a leading =, @, + or - would run as a formula in a spreadsheet.
  const s = String(v);
  return /^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s)) ? `'${s}` : s;
}
export function reportCSV({ title, meta = [], tables, notes = [] }) {
  return toCSV([
    [title], ...meta,
    ...tables.flatMap((t) => [[], ...(t.heading ? [[t.heading]] : []), t.columns.map((c) => c.label),
      ...[...t.rows, ...(t.total ? [t.total] : [])].map((r) => t.columns.map((c) => csvValue(c, r)))]),
    ...(notes.length ? [[], ...notes.map((n) => [n])] : []),
  ]);
}

const withProperty = (multi, columns) => (multi ? [{ key: "property", label: "Property" }, ...columns] : columns);

// ── Occupancy ───────────────────────────────────────────────────────────────
// The rent billed each month for a unit: its people's rent schedules that haven't ended. null = nobody set one up.
export function billedRent(members, schedules, today) {
  const ids = new Set(members.map((t) => t.id));
  const rent = schedules.filter((s) => ids.has(s.tenant_id) && String(s.category || "").trim().toLowerCase() === "rent" && s.active !== false && !scheduleEnded(s, today));
  return rent.length ? rent.reduce((t, s) => t + cents(s.amount), 0) : null;
}

export function vacancyReport({ units, tenants, pastTenants, schedules, propertyName, today, multi }) {
  const lives = (u) => tenants.filter((t) => t.unit_id === u.id);
  const vacant = units.filter((u) => !lives(u).length).map((u) => {
    const ends = pastTenants.filter((t) => t.unit_id === u.id && t.lease_end && String(t.lease_end).slice(0, 10) <= today).map((t) => String(t.lease_end).slice(0, 10)).sort();
    const since = ends.at(-1) || null, days = since ? daysBetween(since, today) : null, rent = cents(u.rent_amount);
    return { id: u.id, property: propertyName(u.property_id), unit: u.unit_number || "—", rent, since, days, lost: days == null ? null : Math.round((rent * 12 * days) / 365) };
  }).sort(byUnit);
  const occupied = units.filter((u) => lives(u).length).map((u) => {
    const listed = cents(u.rent_amount), billed = billedRent(lives(u), schedules, today);
    return { id: u.id, property: propertyName(u.property_id), unit: u.unit_number || "—", tenant: households(lives(u)), listed, billed, gap: billed == null ? null : listed - billed };
  }).sort(byUnit);
  return {
    vacant, occupied,
    tables: [
      { heading: "Vacant units", empty: "Every unit is occupied.", rows: vacant,
        columns: withProperty(multi, [{ key: "unit", label: "Unit", type: "unit" }, { key: "rent", label: "Listed rent", type: "money" }, { key: "since", label: "Last lease ended", type: "date" }, { key: "days", label: "Days vacant", type: "int" }, { key: "lost", label: "Estimated lost rent", type: "money" }]),
        total: vacant.length > 1 ? { property: "Total", unit: multi ? "" : "Total", rent: sum(vacant, "rent"), days: null, lost: sum(vacant, "lost") } : null },
      { heading: "Loss to lease", empty: "No occupied units.", rows: occupied,
        columns: withProperty(multi, [{ key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, { key: "listed", label: "Listed rent", type: "money" }, { key: "billed", label: "Billed rent", type: "money" }, { key: "gap", label: "Gap per month", type: "money" }]),
        total: occupied.length ? { property: "Total", unit: multi ? "" : "Total", listed: sum(occupied, "listed"), billed: sum(occupied, "billed"), gap: sum(occupied, "gap") } : null },
    ],
  };
}

const AFTER = { month_to_month: ["Goes month to month", "muted"], terminate: ["Tenant leaving", "amber"] };
export function expiryRows({ units, tenants, propertyName, today, horizon = 180 }) {
  return units.flatMap((u) => {
    const members = tenants.filter((t) => t.unit_id === u.id && t.lease_end);
    if (!members.length) return [];
    const end = members.map((t) => String(t.lease_end).slice(0, 10)).sort()[0], days = daysBetween(today, end);
    if (days > horizon) return [];
    const action = members[0].lease_end_action;
    const [after, afterTone] = !action ? ["Not decided", "amber"] : AFTER[action] || ["Lease ends", "amber"];
    return [{ id: u.id, tenantId: members[0].id, property: propertyName(u.property_id), unit: u.unit_number || "—", tenant: households(members), rent: cents(u.rent_amount), end, days,
      left: days < 0 ? "Ended" : days === 0 ? "Today" : plural(days, "day"), leftTone: days < 60 ? "amber" : "muted", after, afterTone }];
  }).sort((a, b) => a.days - b.days || byUnit(a, b));
}

// ── Delinquency ─────────────────────────────────────────────────────────────
export const BUCKETS = [["b30", "0–30 days"], ["b60", "31–60 days"], ["b90", "61–90 days"], ["b91", "Over 90 days"]];
const bucketOf = (days) => (days > 90 ? "b91" : days > 60 ? "b90" : days > 30 ? "b60" : "b30");

// balances: a2_tenant_balances rows. A shared lease's balance is repeated on every roommate, and a roommate can also have
// a row of their own (a fee charged to one person, or a credit). One row per household that owes, each amount counted once.
export function owingHouseholds(balances) {
  const leaseOf = new Map((balances || []).filter((r) => r.lease_id).map((r) => [r.tenant_id, r.lease_id])), map = new Map();
  for (const r of balances || []) {
    const id = leaseOf.get(r.tenant_id) || r.tenant_id;
    if (!map.has(id)) map.set(id, { id, tenantIds: [], names: [], property: r.property_name || "", open: 0, credit: 0, balance: 0, leaseSeen: false });
    const h = map.get(id);
    if (!h.tenantIds.includes(r.tenant_id)) { h.tenantIds.push(r.tenant_id); h.names.push(displayName(r.tenant_name)); }
    if (r.lease_id && h.leaseSeen) continue;
    if (r.lease_id) h.leaseSeen = true;
    h.open += Number(r.open_cents); h.credit += Number(r.credit_cents); h.balance += Number(r.balance_cents);
  }
  return [...map.values()].filter((h) => h.balance > 0);
}
// charges: the open charges of everyone in the household; roommates return the shared ones twice.
export function agingRow(household, all, unit) {
  const charges = [...new Map(all.map((c) => [c.charge_id, c])).values()];
  const row = { ...household, tenant: household.names.sort().join(" & "), unit: unit || "—", charges, ...Object.fromEntries(BUCKETS.map(([k]) => [k, 0])) };
  for (const c of charges) row[bucketOf(Number(c.days_past_due))] += Number(c.open_cents);
  row.unaged = row.open - BUCKETS.reduce((s, [k]) => s + row[k], 0);   // 0 unless the two ledger reads disagree
  return row;
}
export function agingTable(rows, multi) {
  const keys = [...BUCKETS.map(([k]) => k), "credit", "balance"];
  return { empty: "Nobody owes a balance.", rows,
    columns: withProperty(multi, [{ key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, ...BUCKETS.map(([key, label]) => ({ key, label, type: "money", blankZero: true })), { key: "credit", label: "Credit", type: "money", blankZero: true }, { key: "balance", label: "Balance due", type: "money", tone: "red" }]),
    total: rows.length ? { property: "Total", unit: multi ? "" : "Total", ...Object.fromEntries(keys.map((k) => [k, sum(rows, k)])) } : null };
}

// ── Taxes ───────────────────────────────────────────────────────────────────
// IRS Schedule E (Form 1040), Part I. Every income account is rent received; an expense account without its own line is "Other".
const LINES = [[5, "Advertising", ["5850"]], [7, "Cleaning and maintenance", ["5500", "5600"]], [9, "Insurance", ["5200"]], [10, "Legal and other professional fees", ["5800"]],
  [11, "Management fees", ["5400", "6100"]], [12, "Mortgage interest paid to banks", null], [14, "Repairs", ["5000"]], [15, "Supplies", ["5700"]], [16, "Taxes", ["5300"]], [17, "Utilities", ["5100"]], [18, "Depreciation", null], [19, "Other", []]];
export function scheduleE(statement) {
  const mapped = new Set(LINES.flatMap(([, , codes]) => codes || []));
  const names = (list) => list.map((l) => l.name).join(", ");
  const expenses = LINES.map(([line, name, codes]) => {
    if (!codes) return { id: line, line, name, from: "Not tracked in Modus. Your CPA adds this.", amount: null };
    const list = statement.expenses.filter((l) => codes.includes(l.code) || (line === 19 && !mapped.has(l.code)));
    return { id: line, line, name, from: names(list), amount: sum(list, "cents") };
  });
  const income = { id: 3, line: 3, name: "Rents received", from: names(statement.income), amount: statement.totalIncome };
  const out = sum(expenses, "amount");
  return { income: income.amount, expenses: out, net: income.amount - out, table: {
    columns: [{ key: "line", label: "Line", type: "text" }, { key: "name", label: "Schedule E line", lead: true }, { key: "from", label: "From your books" }, { key: "amount", label: "Amount", type: "money" }],
    rows: [income, ...expenses, { id: 20, line: 20, name: "Total expenses", amount: out, _total: true }, { id: 21, line: 21, name: "Income or (loss) before untracked lines", amount: income.amount - out, _total: true }] } };
}

// ── Cash flow ───────────────────────────────────────────────────────────────
export function monthsIn(from, to) {
  const list = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) list.push(m);
  return list;
}
// statements: [{ month: "2026-12", model }] oldest first.
export function cashFlowRows(statements, thisMonth) {
  let before = null;
  return statements.map(({ month, model }) => {
    const rent = sum(model.income.filter((l) => l.code === "4000"), "cents"), noi = model.totalIncome - model.totalExpenses;
    const label = dateOnly(`${month}-01`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
    const row = { id: month, month: month === thisMonth ? `${label}, so far` : label, rent, other: model.totalIncome - rent, expenses: model.totalExpenses, noi,
      oer: model.totalIncome > 0 ? (model.totalExpenses / model.totalIncome) * 100 : null, change: before == null ? null : noi - before };
    before = noi;
    return row;
  });
}
export function cashFlowTable(rows) {
  const t = Object.fromEntries(["rent", "other", "expenses", "noi"].map((k) => [k, sum(rows, k)])), income = t.rent + t.other;
  return { rows, total: { month: "Total", ...t, oer: income > 0 ? (t.expenses / income) * 100 : null, change: null },
    columns: [{ key: "month", label: "Month", lead: true }, { key: "rent", label: "Gross rent", type: "money" }, { key: "other", label: "Other income", type: "money" }, { key: "expenses", label: "Operating expenses", type: "money" }, { key: "noi", label: "Net operating income", type: "money", strong: true }, { key: "oer", label: "Expense ratio", type: "pct" }, { key: "change", label: "Change from month before", type: "money" }] };
}
// Property costs other than the fee Modus posts by itself. None recorded means the profit shown is too high.
export const hasPropertyCosts = (models) => models.some((m) => m.expenses.some((l) => l.code !== "6100" && l.cents !== 0));

// ── Deposits ────────────────────────────────────────────────────────────────
// entries: the ledger's Security Deposits Held lines (a1_account_transactions gives debits as positive, so held money is
// negative there). Roommates each carry the lease's deposit on file: it counts once per household.
export function depositReport({ entries, payments, tenants, pastTenants, units, propertyName, multi }) {
  const person = new Map([...tenants, ...pastTenants].map((t) => [t.id, t])), unitById = new Map(units.map((u) => [u.id, u]));
  const payer = new Map(payments.map((p) => [p.id, p.tenant_id])), held = new Map();
  let unmatched = 0;
  for (const e of entries) {
    const t = person.get(payer.get(e.source_id)), amount = -Number(e.amount_cents);
    if (!t || !unitById.has(t.unit_id)) { unmatched += amount; continue; }
    const key = `${t.unit_id}:${t.archived ? t.id : "now"}`;
    held.set(key, (held.get(key) || 0) + amount);
  }
  const row = (u, members, past) => {
    const file = Math.max(0, ...members.map((t) => cents(t.security_deposit))), books = held.get(`${u.id}:${past ? members[0].id : "now"}`) || 0;
    const [status, statusTone] = past ? ["Moved out, still held", "amber"] : books && books === file ? ["Held", "green"] : books && !file ? ["In books only", "amber"] : books ? ["Amounts differ", "amber"] : file ? ["On file, not in books", "amber"] : ["None recorded", "muted"];
    return { id: `${u.id}${past ? members[0].id : ""}`, property: propertyName(u.property_id), unit: u.unit_number || "—", tenant: households(members),
      start: members.map((t) => t.lease_start).filter(Boolean).sort()[0] || null, file, books, status, statusTone, forwarding: past ? "Not on file" : null };
  };
  const rows = [
    ...units.flatMap((u) => { const m = tenants.filter((t) => t.unit_id === u.id); return m.length ? [row(u, m, false)] : []; }),
    ...pastTenants.flatMap((t) => (unitById.has(t.unit_id) && held.get(`${t.unit_id}:${t.id}`) ? [row(unitById.get(t.unit_id), [t], true)] : [])),
  ].sort(byUnit);
  if (unmatched) rows.push({ id: "unmatched", property: "", unit: "—", tenant: "Not matched to a tenant", start: null, file: null, books: unmatched, status: "Needs review", statusTone: "amber", forwarding: null });
  return { rows, held: sum(rows, "books"), table: { rows, empty: "No tenants yet.",
    total: { property: "Total", unit: multi ? "" : "Total", file: sum(rows, "file"), books: sum(rows, "books") },
    columns: withProperty(multi, [{ key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, { key: "start", label: "Lease start", type: "date" }, { key: "file", label: "On tenant's file", type: "money" }, { key: "books", label: "Held in books", type: "money", strong: true }, { key: "status", label: "Status", type: "status" }, { key: "forwarding", label: "Forwarding address" }]) } };
}

// ── Maintenance ─────────────────────────────────────────────────────────────
const TRADES = [["hvac", "HVAC", /hvac|^ac$|heat|furnace/], ["plumbing", "Plumbing", /plumb/], ["electrical", "Electrical", /electric/], ["turns", "Turns", /turn|make.?ready|move.?out|paint|clean/]];
export function maintenanceReport({ tickets, units, propertyName, from, to, multi }) {
  const byId = new Map(units.map((u) => [u.id, u])), rows = new Map();
  const done = tickets.filter((t) => { const d = resolvedOn(t); if (!d) return false; const day = d.toLocaleDateString("en-CA"); return day >= from && day <= to && byId.has(t.unit_id); });
  for (const t of done) {
    const u = byId.get(t.unit_id), c = String(t.category || "").trim().toLowerCase(), trade = TRADES.find(([, , re]) => re.test(c))?.[0] || "other", cost = t.cost == null ? 0 : cents(t.cost);
    if (!rows.has(u.id)) rows.set(u.id, { id: u.id, property: propertyName(u.property_id), unit: u.unit_number || "—", hvac: 0, plumbing: 0, electrical: 0, turns: 0, other: 0, tickets: 0, uncosted: 0, cost: 0, list: [] });
    const r = rows.get(u.id);
    r[trade] += cost; r.cost += cost; r.tickets += 1; if (t.cost == null) r.uncosted += 1;
    r.list.push({ id: t.id, title: t.title || "Request", trade: categoryLabel(t.category) || "Other", on: resolvedOn(t), cost: t.cost == null ? null : cost });
  }
  const list = [...rows.values()].sort((a, b) => b.cost - a.cost || byUnit(a, b));
  const keys = ["hvac", "plumbing", "electrical", "turns", "other", "tickets", "uncosted", "cost"];
  const total = { property: "Total", unit: multi ? "" : "Total", ...Object.fromEntries(keys.map((k) => [k, sum(list, k)])) };
  return { rows: list, total, table: { rows: list, total: list.length ? total : null, empty: "No completed tickets in this period.",
    columns: withProperty(multi, [{ key: "unit", label: "Unit", type: "unit" }, { key: "tickets", label: "Completed", type: "int" }, ...TRADES.map(([key, label]) => ({ key, label, type: "money", blankZero: true })), { key: "other", label: "Other", type: "money", blankZero: true }, { key: "uncosted", label: "No cost logged", type: "int", blankZero: true }, { key: "cost", label: "Total cost", type: "money", strong: true }]) } };
}

// ── Directory ───────────────────────────────────────────────────────────────
export function insuranceStatus(tenant, today) {
  if (!tenant.insurance_url) return ["Not on file", "muted"];
  if (!tenant.insurance_expires) return ["On file", "green"];
  const days = daysBetween(today, tenant.insurance_expires);
  return days < 0 ? [`Expired ${fmtDay(tenant.insurance_expires)}`, "red"] : [`Until ${fmtDay(tenant.insurance_expires)}`, days <= 30 ? "amber" : "green"];
}
export function directoryRows({ tenants, units, propertyName, progress, today }) {
  const byId = new Map(units.map((u) => [u.id, u]));
  return tenants.filter((t) => byId.has(t.unit_id)).map((t) => {
    const u = byId.get(t.unit_id), bank = linkedBank(progress, t), [insurance, insuranceTone] = insuranceStatus(t, today);
    return { id: t.id, property: propertyName(u.property_id), unit: u.unit_number || "—", tenant: displayName(t.name) || "—", email: t.email || null, phone: t.phone || null,
      bank: bank ? "Linked" : bank === null ? "Not linked" : "Couldn't check", bankTone: bank ? "green" : bank === null ? "amber" : "muted", insurance, insuranceTone };
  }).sort((a, b) => byUnit(a, b) || a.tenant.localeCompare(b.tenant));
}

// Money received per month, net of refunds, for the small bars on Money.
export function collectedByMonth(payments, net, thisMonth, count = 6) {
  const months = monthsIn(addMonths(thisMonth, 1 - count), thisMonth), totals = new Map(months.map((m) => [m, 0]));
  for (const p of payments) {
    const m = String(p.paid_at || p.created_at || "").slice(0, 7);
    if (isCollected(p) && totals.has(m)) totals.set(m, totals.get(m) + net(p));
  }
  return months.map((m) => ({ id: m, label: dateOnly(`${m}-01`).toLocaleDateString("en-US", { month: "short" }), cents: totals.get(m) }));
}
