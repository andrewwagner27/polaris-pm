import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildStatement, parseCSV } from "../src/lib/accounting.js";
import { agingRow, agingTable, billedRent, cashFlowRows, cashFlowTable, cellText, collectedByMonth, depositReport, directoryRows, expiryRows, hasPropertyCosts, maintenanceReport, monthsIn, owingHouseholds, reportCSV, scheduleE, vacancyReport } from "../src/lib/reports.js";
import { buildPDF } from "../src/lib/reportExport.js";

const today = "2026-12-22";
const units = [{ id: "u1", property_id: "p", unit_number: "1", rent_amount: 1000 }, { id: "u2", property_id: "p", unit_number: "2", rent_amount: 1200.5 }, { id: "u10", property_id: "p", unit_number: "10", rent_amount: 900 }];
const tenants = [
  { id: "a", user_id: "ua", unit_id: "u2", name: "ann lee", security_deposit: 500, lease_start: "2026-01-01", lease_end: "2027-01-10", lease_end_action: "month_to_month", email: "=1+1", phone: "+1 555 010 0000", insurance_url: "x", insurance_expires: "2026-12-01" },
  { id: "b", unit_id: "u2", name: "Bo Lee", security_deposit: 500, lease_start: "2026-01-01", lease_end: "2027-01-10", lease_end_action: "month_to_month" },
  { id: "c", unit_id: "u10", name: "Cy Fox", security_deposit: 300, lease_end: "2027-12-01" }];
const pastTenants = [{ id: "z", unit_id: "u1", name: "Zed Orr", archived: true, lease_end: "2026-12-12", security_deposit: 700 }];
const base = { units, tenants, pastTenants, propertyName: () => "Sample", today, multi: false };
const line = (code, name, type, cents) => ({ account_code: code, account_name: name, account_type: type, amount_cents: cents });

test("vacancy: days since the last lease ended, and lost rent by the day", () => {
  const schedules = [{ tenant_id: "a", category: "Rent", amount: 1100, active: true }, { tenant_id: "a", category: "Pet", amount: 50, active: true }];
  const v = vacancyReport({ ...base, schedules });
  assert.deepEqual(v.vacant.map((r) => [r.unit, r.days, r.lost]), [["1", 10, Math.round((100000 * 12 * 10) / 365)]]);
  assert.deepEqual(v.occupied.map((r) => [r.unit, r.gap]), [["2", 10050], ["10", null]], "unknown billed rent is unknown, not a loss");
  assert.equal(billedRent([tenants[2]], schedules, today), null);
});

test("lease expiration: one row per household, inside the window", () => {
  const rows = expiryRows(base);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].tenant, rows[0].days, rows[0].leftTone, rows[0].after], ["Ann Lee & Bo Lee", 19, "amber", "Goes month to month"]);
});

test("aging: roommates share one balance, and the buckets add up to it", () => {
  const owing = owingHouseholds([{ tenant_id: "a", lease_id: "L", tenant_name: "ann lee", open_cents: 1000, credit_cents: 100, balance_cents: 900 }, { tenant_id: "b", lease_id: "L", tenant_name: "Bo Lee", open_cents: 1000, credit_cents: 100, balance_cents: 900 }, { tenant_id: "c", lease_id: "M", balance_cents: 0 }]);
  assert.equal(owing.length, 1);
  const row = agingRow(owing[0], [-5, 30, 31, 60, 61, 90, 91].map((d, i) => ({ charge_id: i, days_past_due: d, open_cents: i === 0 ? 400 : 100 })), "2");
  assert.deepEqual([row.b30, row.b60, row.b90, row.b91, row.unaged], [500, 200, 200, 100, 0]);
  assert.equal(agingTable([row], false).total.balance, 900);
});

test("aging: one roommate's own fee joins the shared lease row, and shared charges count once", () => {
  const lease = (id, name) => ({ tenant_id: id, lease_id: "L", tenant_name: name, open_cents: 1000, credit_cents: 0, balance_cents: 1000 });
  const owing = owingHouseholds([{ tenant_id: "a", lease_id: null, tenant_name: "Ann", open_cents: 50, credit_cents: 0, balance_cents: 50 }, lease("a", "Ann"), lease("b", "Bo")]);
  assert.deepEqual([owing.length, owing[0].balance, owing[0].tenantIds], [1, 1050, ["a", "b"]]);
  const rent = { charge_id: "r", days_past_due: 3, open_cents: 1000 };
  assert.equal(agingRow(owing[0], [rent, { charge_id: "f", days_past_due: 3, open_cents: 50 }, rent], "2").unaged, 0);
});

test("deposits: once per household, tied to the ledger, unmatched money kept in the total", () => {
  const entries = [{ source_id: "p1", amount_cents: -50000 }, { source_id: "p2", amount_cents: -70000 }, { source_id: "gone", amount_cents: -100 }];
  const d = depositReport({ ...base, entries, payments: [{ id: "p1", tenant_id: "b" }, { id: "p2", tenant_id: "z" }] });
  assert.equal(d.held, 120100);
  assert.deepEqual(d.rows.map((r) => [r.unit, r.file, r.books, r.status]), [["1", 70000, 70000, "Moved out, still held"], ["2", 50000, 50000, "Held"], ["10", 30000, 0, "On file, not in books"], ["—", null, 100, "Needs review"]]);
});

const model = buildStatement([line("4000", "Rent", "income", 100000), line("4100", "Late Fees", "income", 5000), line("5000", "Repairs", "expense", 20000), line("6100", "Modus Management Fee", "expense", 5000), line("5999", "Odd", "expense", 700)]);
test("Schedule E: every dollar lands on a line; untracked lines are blank, not zero", () => {
  const e = scheduleE(model), at = (n) => e.table.rows.find((r) => r.line === n).amount;
  assert.deepEqual([at(3), at(11), at(14), at(19), at(20), at(21)], [105000, 5000, 20000, 700, 25700, 79300]);
  assert.deepEqual([at(12), at(18)], [null, null]);
  assert.equal(e.expenses, model.totalExpenses);
});

test("cash flow: NOI, expense ratio and change by month", () => {
  assert.deepEqual(monthsIn("2026-11", "2027-01"), ["2026-11", "2026-12", "2027-01"]);
  const rows = cashFlowRows([{ month: "2026-11", model: buildStatement([]) }, { month: "2026-12", model }], "2026-12");
  assert.deepEqual([rows[0].oer, rows[0].change, rows[1].noi, rows[1].other, rows[1].change], [null, null, 79300, 5000, 79300]);
  assert.match(rows[1].month, /so far/);
  assert.equal(cashFlowTable(rows).total.noi, 79300);
  assert.equal(hasPropertyCosts([buildStatement([line("6100", "Fee", "expense", 5)])]), false);
  assert.equal(hasPropertyCosts([model]), true);
});

test("maintenance spend: completed tickets only, a missing cost is counted, not shown as free", () => {
  const t = (id, unit_id, category, cost, status = "resolved", resolved_at = "2026-12-10T15:00:00Z") => ({ id, unit_id, category, cost, status, resolved_at });
  const m = maintenanceReport({ ...base, from: "2026-01-01", to: today, tickets: [t(1, "u2", "HVAC", 100.25), t(2, "u2", "plumbing", null), t(3, "u10", "other", 10), t(4, "u2", "hvac", 9, "open", null), t(5, "u2", "hvac", 9, "resolved", "2025-06-01T12:00:00Z")] });
  assert.deepEqual([m.total.cost, m.total.tickets, m.total.uncosted, m.rows[0].hvac], [11025, 3, 1, 10025]);
});

test("directory: expired insurance is flagged and an unread bank status isn't called unlinked", () => {
  const rows = directoryRows({ ...base, progress: null });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].bank, "Couldn't check");
  assert.equal(rows[0].insuranceTone, "red");
});

test("CSV: same figures as the screen, and typed text can't run as a formula", () => {
  const rows = directoryRows({ ...base, progress: null });
  const csv = parseCSV(reportCSV({ title: "T", tables: [{ columns: [{ key: "email", label: "Email" }, { key: "phone", label: "Phone" }], rows: rows.slice(0, 1) }] }));
  assert.deepEqual(csv.at(-1), ["'=1+1", "+1 555 010 0000"]);
  assert.equal(cellText({ key: "x", type: "money" }, { x: 0 }), "$0.00");
  assert.equal(cellText({ key: "x", type: "money" }, {}), "—");
});

test("PDF: a real file with every table, including an empty one", async () => {
  const e = scheduleE(model), v = vacancyReport({ ...base, schedules: [] });
  const doc = await buildPDF({ title: "Sample", meta: [["Property", "Sample"]], kpis: [{ label: "A", value: "$1" }], tables: [e.table, ...v.tables, { columns: [{ key: "a", label: "A" }], rows: [], empty: "None." }], notes: ["A note."] });
  assert.ok(doc.output("arraybuffer").byteLength > 3000);
  assert.ok(doc.getNumberOfPages() >= 1);
});

test("money collected by month skips voided and pending payments", () => {
  const p = (status, day, extra) => ({ status, paid_at: `${day}T15:00:00Z`, amount: 1, ...extra });
  const m = collectedByMonth([p("paid", "2026-12-02"), p("pending", "2026-12-03"), p("paid", "2026-11-02", { voided_at: "x" })], () => 100, "2026-12", 2);
  assert.deepEqual(m.map((x) => x.cents), [0, 100]);
});

test("reports stop on a failed read instead of showing an empty building", () => {
  const src = readFileSync(new URL("../src/LandlordReports.jsx", import.meta.url), "utf8");
  assert.match(src, /if \(failed\) throw new Error/);
});
