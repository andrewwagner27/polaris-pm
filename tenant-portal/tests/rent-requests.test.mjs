import test from "node:test";
import assert from "node:assert/strict";
import { buildRequests, fetchRequests, filterRequests, focusMonth, matchesStatus, rentBreakdown, requestTotals, scheduleEnded, shortMonth, unitsWithoutRent } from "../src/lib/rentRequests.js";

const units = [{ id: "u10", unit_number: "10" }, { id: "u11", unit_number: "11" }, { id: "u3", unit_number: "3" }];
const W = { id: "w", name: "Whitney", unit_id: "u10" }, D = { id: "d", name: "Daniel", unit_id: "u11" }, L = { id: "l", name: "Louie", unit_id: "u11" };
const leaseByTenant = new Map([["w", "L10"], ["d", "L11"], ["l", "L11"]]);
const row = (charge_id, due_date, amount_cents, applied_cents = 0, category = "Rent") => ({ charge_id, category, due_date, amount_cents, applied_cents, open_cents: amount_cents - applied_cents });
const today = "2026-12-19";
const build = (results, extra = {}) => buildRequests(results, { units, leaseByTenant, today, ...extra });
const status = (r, extra) => build([{ tenant: W, rows: [r] }], extra)[0].status;

test("a shared lease charge is one request with both names", () => {
  const jan = row("c11", "2027-01-01", 120000);
  const list = build([{ tenant: L, rows: [jan] }, { tenant: D, rows: [jan] }]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].members.map((t) => t.name), ["Daniel", "Louie"]);
  assert.equal(requestTotals(list).requested, 120000);
});

test("status follows the ledger and the due date", () => {
  assert.equal(status(row("a", "2027-01-01", 100)), "upcoming");
  assert.equal(status(row("a", "2026-12-19", 100)), "due");
  assert.equal(status(row("a", "2026-12-01", 100)), "past_due");
  assert.equal(status(row("a", "2026-12-01", 100, 40)), "past_due");
  assert.equal(status(row("a", "2027-01-01", 100, 40)), "partial");
  assert.equal(status(row("a", "2026-12-01", 100, 100)), "paid");
});

test("a clearing bank payment covers the oldest open rent only", () => {
  const payments = [{ status: "pending", lease_id: "L10", tenant_id: "w", category: "Rent", amount_cents: 150 }];
  const list = build([{ tenant: W, rows: [row("feb", "2027-02-01", 100), row("jan", "2027-01-01", 100), row("fee", "2026-12-12", 50, 0, "Late Fee")] }], { payments });
  const by = Object.fromEntries(list.map((r) => [r.id, r]));
  assert.equal(by.jan.status, "processing");
  assert.equal(by.feb.processingCents, 50);
  assert.equal(by.feb.status, "upcoming");
  assert.equal(by.fee.processingCents, 0);
  assert.deepEqual(requestTotals(list), { requested: 250, paid: 0, processing: 150, open: 100 });
});

test("filters: month, type, tenant, exact unit and status", () => {
  const list = build([{ tenant: W, rows: [row("dec", "2026-12-01", 100, 100), row("fee", "2026-12-12", 50, 50, "Late Fee"), row("jan", "2027-01-01", 100)] }, { tenant: D, rows: [row("d", "2027-01-01", 120)] }]);
  const ids = (f) => filterRequests(list, f).map((r) => r.id).sort();
  assert.deepEqual(ids({ month: "2027-01" }), ["d", "jan"]);
  assert.deepEqual(ids({ category: "Late Fee" }), ["fee"]);
  assert.deepEqual(ids({ tenantId: "d" }), ["d"]);
  assert.deepEqual(ids({ search: "unit 11" }), ["d"]);
  assert.deepEqual(ids({ search: "1" }), []);
  assert.deepEqual(ids({ search: "whit", month: "2026-12" }), ["dec", "fee"]);
  assert.deepEqual(list.filter((r) => matchesStatus(r, "unpaid")).map((r) => r.id).sort(), ["d", "jan"]);
});

test("an occupied unit without rent is named; a vacant one is not", () => {
  const list = build([{ tenant: W, rows: [row("jan", "2027-01-01", 100)] }, { tenant: D, rows: [row("fee", "2027-01-01", 50, 0, "Late Fee")] }]);
  assert.deepEqual(unitsWithoutRent(list, { tenants: [W, D], units, month: "2027-01" }), ["11"]);
});

test("the page opens on next month once early payment is near", () => {
  assert.equal(focusMonth("2026-12-19"), "2027-01");
  assert.equal(focusMonth("2027-01-05"), "2027-01");
});

test("a schedule starting January 1 reads Jan, and a finished one stops counting", () => {
  assert.equal(shortMonth("2027-01-01"), "Jan 2027");
  assert.equal(scheduleEnded({ end_date: "2026-12-11" }, today), true);
  assert.equal(scheduleEnded({ end_date: "2027-04-01" }, today), false);
  assert.equal(scheduleEnded({ end_date: null }, today), false);
});

test("one failed read fails the list instead of hiding a unit", async () => {
  const client = { rpc: async (_fn, a) => a.p_tenant === "d" ? { error: { message: "down" } } : { data: [] } };
  await assert.rejects(fetchRequests(client, { tenants: [W, D], units, leaseByTenant, today }), /down/);
});

test("the breakdown shows only on rent billed at the schedule's amount", () => {
  const [dec, fee, jan] = build([{ tenant: W, rows: [row("dec", "2026-12-01", 142500), row("fee", "2026-12-12", 147500, 0, "Late Fee"), row("jan", "2027-01-01", 147500)] }]);
  const ctx = { tenants: [W, D], schedules: [{ tenant_id: "d", category: "Rent", amount: 1475, note: "wrong unit" }, { tenant_id: "w", category: "Rent", amount: 1475, note: "Base rent $1,425 + parking $50" }] };
  assert.equal(rentBreakdown(jan, ctx), "Base rent $1,425 + parking $50");
  assert.equal(rentBreakdown(dec, ctx), "");
  assert.equal(rentBreakdown(fee, ctx), "");
});

test("rent paid ahead for a later month doesn't make next month look paid", async () => {
  const jan = { charge_id: "jan", category: "Rent", due_date: "2027-01-01", amount_cents: 130000 };
  const seen = [];
  const client = { rpc: async (_, { p_as_of }) => { seen.push(p_as_of); const early = p_as_of < "2027-05-01"; return { data: [{ ...jan, applied_cents: early ? 0 : 125000, open_cents: early ? 130000 : 5000 }, ...(early ? [] : [{ charge_id: "jun", category: "Rent", due_date: "2027-06-01", amount_cents: 1, applied_cents: 0, open_cents: 1 }])] }; } };
  const list = await fetchRequests(client, { tenants: [W], units, leaseByTenant, today: "2026-12-22" });
  assert.deepEqual(seen.sort(), ["2027-01-31", "2027-12-01"]);
  assert.deepEqual(list.map((r) => [r.id, r.openCents]), [["jan", 130000], ["jun", 1]], "later charges are still listed");
});
