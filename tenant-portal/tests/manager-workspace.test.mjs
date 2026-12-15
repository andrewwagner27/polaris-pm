// Rules behind the manager workspace (src/lib/managerWorkspace.js), plus the columns its queries rely on.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as W from "../src/lib/managerWorkspace.js";

const now = new Date("2026-12-13T15:00:00");
const ago = (days, h = 0) => new Date(now - days * W.DAY - h * 36e5).toISOString();
const base = (over = {}) => ({
  properties: [{ id: "p1", name: "Maple" }, { id: "p2", name: "Birch" }],
  units: [{ id: "u1", property_id: "p1", unit_number: "1", rent_amount: 1000 }, { id: "u2", property_id: "p2", unit_number: "A", rent_amount: 2000 }],
  tenants: [{ id: "t1", user_id: "login1", unit_id: "u1", name: "Ann", lease_end: "2027-11-30", insurance_url: "x", insurance_expires: "2027-11-30", rent_due_day: 1 },
    { id: "t2", user_id: "login2", unit_id: "u2", name: "Bo", lease_end: "2027-11-30", insurance_url: "x", insurance_expires: "2027-11-30", rent_due_day: 1 }],
  payments: [{ id: "a", tenant_id: "t1", category: "Rent", amount_cents: 100000, status: "paid", created_at: ago(11) }, { id: "b", tenant_id: "t2", category: "Rent", amount_cents: 200000, status: "paid", created_at: ago(11) }],
  tickets: [], messages: [], inspections: [], approvals: [], prospects: [], ...over,
});
const ws = (over, ids) => W.buildWorkspace(base(over), ids);
const queue = (over, opts = {}) => W.buildQueue(ws(over), { now, ...opts });
const msg = (sender_id, h, x = {}) => ({ id: `${sender_id}${h}`, tenant_id: "t1", sender_id, body: "hi", created_at: ago(0, h), ...x });
const ticket = (x) => ({ id: "k", unit_id: "u1", tenant_id: "t1", title: "Leak", status: "open", priority: "normal", created_at: ago(1), ...x });

test("a portfolio with nothing open has an empty queue", () => assert.deepEqual(queue(), []));

describe("property selector", () => {
  const over = { tickets: [ticket({ id: "k1" }), ticket({ id: "k2", unit_id: "u2", tenant_id: "t2" })] };
  test("empty selection = all; one or several properties filter every list", () => {
    assert.equal(ws(over).tickets.length, 2);
    assert.deepEqual(ws(over, ["p2"]).tickets.map((t) => t.id), ["k2"]);
    assert.equal(ws(over, ["p1", "p2"]).tickets.length, 2);
    assert.equal(ws(over, ["p1"]).tenants.length, 1);
  });
});

test("units are in numerical order everywhere: 1, 2, 3, 10, 11 (also in the rent list and the queue)", () => {
  const units = ["10", "2", "11", "1", "3"].map((n) => ({ id: `n${n}`, property_id: "p1", unit_number: n, rent_amount: 1000 }));
  const tenants = units.map((u) => ({ id: `t${u.id}`, unit_id: u.id, name: `T${u.unit_number}`, rent_due_day: 1, insurance_url: "x", insurance_expires: "2027-11-30" }));
  const w = ws({ units, tenants, payments: [] });
  assert.deepEqual(w.units.map((u) => u.unit_number), ["1", "2", "3", "10", "11"]);
  assert.deepEqual(W.rentRows(w, now).map((r) => r.unit.unit_number), ["1", "2", "3", "10", "11"]);
  assert.deepEqual(W.buildQueue(w, { now }).filter((i) => i.kind === "rent").map((i) => i.id), ["rent-n1", "rent-n2", "rent-n3", "rent-n10", "rent-n11"]);
});

describe("messages: who is waiting", () => {
  const state = (messages) => W.buildThreads(ws({ messages })).find((t) => t.tenant.id === "t1").state;
  test("tenant wrote last → needs a reply, also for texts stored under the tenant record id", () => {
    assert.equal(state([msg("staff", 5), msg("login1", 2)]), "needs_reply");
    assert.equal(state([msg("t1", 2, { source: "sms" })]), "needs_reply");
  });
  test("the assistant's own message is never shown as a tenant waiting", () => {
    assert.equal(state([msg("login1", 3), msg(null, 2, { agent_name: "Modus" })]), "ai_replied");
    assert.equal(queue({ messages: [msg(null, 2)] }).length, 0);
  });
  test("staff answered → handled; waiting time counts from the first unanswered message", () => {
    assert.equal(state([msg("login1", 3), msg("staff", 2)]), "answered");
    assert.equal(W.buildThreads(ws({ messages: [msg("staff", 9), msg("login1", 6), msg("login1", 1)] }))[0].waitingSince, ago(0, 6));
  });
});

describe("maintenance", () => {
  test("priority 'urgent' without a vendor is for now; with a vendor it is for today", () => {
    assert.equal(W.ticketStep(ticket({ priority: "urgent" }), now).severity, 0);
    assert.equal(W.ticketStep(ticket({ priority: "urgent", vendor_name: "V" }), now).severity, 1);
  });
  test("a passed visit date and finished work both ask for a check; a future visit is on track", () => {
    assert.equal(W.ticketStep(ticket({ vendor_name: "V", status: "in_progress", scheduled_date: "2026-12-11" }), now).tag, "Visit overdue");
    assert.equal(W.ticketStep(ticket({ vendor_name: "V", status: "pending_review", scheduled_date: "2026-12-11" }), now).tag, "Review work");
    assert.equal(W.ticketStep(ticket({ vendor_name: "V", status: "in_progress", scheduled_date: "2026-12-20" }), now).severity, 3);
  });
  test("work already with the owner as a request is listed once", () => {
    const tickets = [ticket({ vendor_name: "V", owner_approval_required: true })];
    const approvals = [{ id: "r", property_id: "p1", status: "pending", title: "Fix", created_at: ago(2), due_date: "2026-12-14", maintenance_request_id: "k" }];
    assert.deepEqual(queue({ tickets, approvals }).map((i) => i.kind), ["approval"]);
    assert.deepEqual(queue({ tickets }).map((i) => i.kind), ["maintenance"]);
  });
});

describe("rent: payments on record, never a balance owed", () => {
  const status = (payments, x = {}) => W.rentRows(ws({ payments, ...x }), now).find((r) => r.unit.id === "u1").status;
  const pay = (s, cents = 100000, x = {}) => ({ id: s + cents, tenant_id: "t1", category: "Rent", amount_cents: cents, status: s, created_at: ago(5), ...x });
  test("each state", () => {
    assert.equal(status([pay("paid")]), "paid");
    assert.equal(status([pay("Paid")]), "paid");
    assert.equal(status([pay("pending")]), "processing");
    assert.equal(status([pay("paid", 40000)]), "partial");
    assert.equal(status([pay("failed")]), "failed");
    assert.equal(status([pay("returned")]), "failed");
    assert.equal(status([]), "unrecorded");
  });
  test("a failed payment that was paid again is paid; a voided payment doesn't count; last month doesn't count", () => {
    assert.equal(status([pay("failed"), pay("paid")]), "paid");
    assert.equal(status([pay("paid", 100000, { voided_at: ago(1) })]), "unrecorded");
    assert.equal(status([pay("paid", 100000, { created_at: ago(40) })]), "unrecorded");
  });
  describe("which month a payment is for", () => {
    const at = (iso) => ({ created_at: `${iso}T17:00:00Z`, paid_at: `${iso}T17:00:00Z` });
    const nov = pay("paid", 100000, { id: "nov", ...at("2026-11-02") });
    const lived = { tenants: base().tenants.map((t) => ({ ...t, lease_start: "2026-01-01" })) };
    const on = (date, payments) => W.rentRows(ws({ payments, ...lived }), new Date(`${date}T15:00:00`)).find((r) => r.unit.id === "u1").status;
    test("rent paid in the last days of November is December's", () => {
      for (const d of ["2026-11-21", "2026-11-25", "2026-11-30"]) assert.equal(on("2026-12-14", [nov, pay("paid", 100000, at(d))]), "paid", d);
      assert.equal(on("2026-12-14", [nov, pay("paid", 100000, at("2026-11-18"))]), "unrecorded");
    });
    test("paid early every month: each payment covers one month only", () => {
      const early = ["2026-10-30", "2026-11-29"].map((d) => pay("paid", 100000, { id: d, ...at(d) }));
      assert.equal(on("2026-11-15", early), "paid");
      assert.equal(on("2026-12-14", early), "paid");
      assert.equal(on("2027-01-05", early), "unrecorded");
    });
    test("with nothing recorded for November, late-November money is November's, not December's", () => {
      assert.equal(on("2026-12-14", [pay("paid", 100000, at("2026-11-28"))]), "unrecorded");
      assert.equal(on("2026-11-29", [pay("paid", 100000, at("2026-11-28"))]), "paid");
    });
    test("December rent paid on the 28th clears December, and January's early rent doesn't hide it", () => {
      assert.equal(on("2026-12-29", [nov, pay("paid", 100000, at("2026-12-28"))]), "paid");
      assert.equal(on("2027-01-05", [nov, pay("paid", 100000, at("2026-12-28"))]), "unrecorded");
    });
    test("a new tenant's early first payment counts; a few cents short is full rent, a real shortfall isn't", () => {
      const tenants = base().tenants.map((t) => ({ ...t, lease_start: "2026-12-01" }));
      assert.equal(W.rentRows(ws({ payments: [pay("paid", 100000, at("2026-11-28"))], tenants }), now).find((r) => r.unit.id === "u1").status, "paid");
      assert.equal(on("2026-12-14", [nov, pay("paid", 99999, at("2026-11-30"))]), "paid");
      assert.equal(on("2026-12-14", [nov, pay("paid", 95000, at("2026-11-30"))]), "partial");
    });
    test("an early payment that failed is a December exception", () => assert.equal(on("2026-12-14", [nov, pay("failed", 100000, at("2026-11-30"))]), "failed"));
  });
  test("only payments recorded as Rent count: pet rent, deposits and uncategorised money never complete the rent", () => {
    for (const category of ["Pet Rent", "Security Deposit", "Late Fee", null]) assert.equal(status([pay("paid", 100000, { category })]), "unrecorded", String(category));
    assert.equal(status([pay("paid", 95000), pay("paid", 5000, { category: "Pet Rent" })]), "partial");
  });
  test("100% only when every household's full rent is recorded; units without rent on file are reported as left out", () => {
    const sum = (cents, units) => W.buildSummary(ws({ payments: [pay("paid", cents), { ...pay("paid", 200000), tenant_id: "t2" }], ...(units ? { units } : {}) }), { now });
    assert.equal(sum(100000).collectedPct, 100);
    assert.equal(sum(99999).collectedPct, 99);
    assert.equal(sum(500000).collected, 300000, "an overpayment never covers someone else");
    assert.equal(sum(100000, base().units.map((u) => (u.id === "u1" ? { ...u, rent_amount: null } : u))).noRentOnFile, 1);
  });
  test("no rent item states a remaining or outstanding amount", () => {
    const items = [...queue({ payments: [pay("paid", 40000)] }), ...queue({ payments: [pay("failed")] }), ...queue({ payments: [] })].filter((i) => i.kind === "rent");
    assert.ok(items.length >= 4);
    for (const i of items) { assert.doesNotMatch(i.tag, /\$/); assert.doesNotMatch(`${i.title} ${i.detail}`, /\$600\b|outstanding|remaining|unpaid|was due|owe|balance/i); }
  });
  test("roommates pay as one household", () => {
    const tenants = [...base().tenants, { id: "t3", unit_id: "u1", name: "Cy" }];
    const rows = W.rentRows(ws({ tenants, payments: [pay("paid", 50000), { ...pay("paid", 50000), id: "z", tenant_id: "t3" }] }), now);
    assert.equal(rows.filter((r) => r.unit.id === "u1").length, 1);
    assert.equal(rows.find((r) => r.unit.id === "u1").status, "paid");
  });
  test("not due yet is not an exception, and nothing is worded as owed or overdue", () => {
    const tenants = base().tenants.map((t) => ({ ...t, rent_due_day: 20 }));
    assert.equal(status([], { tenants }), "upcoming");
    for (const i of queue({ payments: [] })) assert.doesNotMatch(`${i.title} ${i.detail} ${i.tag}`, /\bowe|overdue|balance/i);
  });
});

describe("insurance, leases, vacancies", () => {
  test("no document is 'not confirmed', kept apart from an expired policy", () => {
    assert.equal(W.insuranceStatus({ insurance_url: null, insurance_expires: null }, now), "no_document");
    assert.equal(W.insuranceStatus({ insurance_url: "x", insurance_expires: "2026-12-12" }, now), "expired");
    assert.equal(W.insuranceStatus({ insurance_url: "x", insurance_expires: "2026-12-13" }, now), "expiring");
    assert.match(W.INSURANCE.no_document.note(), /not confirmed either way/);
  });
  test("insurance is optional: a tenant without a document is no task, an expiring policy on file still is", () => {
    const tenants = base().tenants.map((t) => (t.id === "t1" ? { ...t, insurance_url: null, insurance_expires: null } : t));
    assert.deepEqual(queue({ tenants }), []);
    assert.equal(W.INSURANCE.no_document.exception, false);
    const ending = base().tenants.map((t) => (t.id === "t1" ? { ...t, insurance_expires: "2026-12-20" } : t));
    assert.deepEqual(queue({ tenants: ending }).map((i) => i.id), ["ins-t1"]);
  });
  test("a fixed lease that ended needs action; month-to-month simply continues; one item per household", () => {
    assert.equal(W.leaseStatus({ lease_end: "2026-12-01" }, now).severity, 1);
    assert.equal(W.leaseStatus({ lease_end: "2026-12-01", lease_end_action: "month_to_month" }, now), null);
    const tenants = [{ ...base().tenants[0], lease_end: "2027-01-01" }, { id: "t3", unit_id: "u1", name: "Cy", lease_end: "2027-01-01", insurance_url: "x", insurance_expires: "2027-11-30" }, base().tenants[1]];
    assert.equal(queue({ tenants }).filter((i) => i.kind === "lease").length, 1);
  });
  test("archived tenants don't occupy a unit, and no claim about prospects is made if the pipeline failed to load", () => {
    const tenants = base().tenants.map((t) => (t.id === "t1" ? { ...t, archived: true } : t));
    assert.deepEqual(queue({ tenants }).map((i) => i.id), ["vacant-u1"]);
    assert.deepEqual(queue({ tenants }, { errors: { prospects: "missing" } }), []);
    assert.equal(W.buildSummary(ws({ tenants }), { now }).occupancyPct, 50);
  });
});

test("order: emergencies, then urgent repairs and messages about them, other tenants, rent, routine work", () => {
  const items = queue({
    tickets: [ticket({ id: "e", is_emergency: true }), ticket({ id: "r", vendor_name: "V", status: "pending_review", unit_id: "u2", tenant_id: "t2" })],
    messages: [msg("login1", 1), { ...msg("login2", 30), tenant_id: "t2" }], payments: [{ id: "b", tenant_id: "t2", category: "Rent", amount_cents: 200000, status: "paid", created_at: ago(11) }],
  });
  assert.deepEqual(items.map((i) => i.id), ["ticket-e", "msg-t1", "msg-t2", "rent-u1", "ticket-r"]);
});

test("date-only values are calendar days in local time", () => {
  assert.equal(W.daysUntil("2026-12-13", now), 0);
  assert.equal(W.daysUntil("2026-12-12", now), -1);
  assert.equal(W.fmtDay("2026-12-07"), "Dec 7");
});

// Queries once named columns and a table that don't exist; the errors were swallowed and read as "all clear".
describe("manager screens", () => {
  const SRC = path.resolve(import.meta.dirname, "../src");
  const files = [...fs.readdirSync(SRC).filter((f) => /^Manager.*\.jsx$/.test(f)), "lib/managerData.jsx", "ui/manager.jsx"];
  const all = files.map((f) => fs.readFileSync(path.join(SRC, f), "utf8")).join("\n");
  test("no query on tenant_ledger_entries, payment RPCs or inspection columns that don't exist", () => {
    assert.doesNotMatch(all, /tenant_ledger_entries|a2_pay_rent|completed_at/);
    assert.match(all, /from\("inspections"\)\.select\("id, tenant_id, inspection_date, status/);
  });
  test("no writes to money, tenants, units or properties", () => {
    for (const t of ["payments", "recurring_charges", "tenants", "units", "properties", "inspections"]) assert.doesNotMatch(all, new RegExp(`from\\("${t}"\\)\\s*\\.(insert|update|upsert|delete)`));
  });
  test("replies always carry the recipient, and the vendor phone on file is never blanked", () => {
    assert.match(all, /from\("messages"\)\.insert\(\{[^}]*recipient_id: tenant\.user_id/);
    assert.match(all, /if \(form\.vendor_phone\.trim\(\)\) patch\.vendor_phone/);
  });
});

test("insurance submissions remain unverified until reviewed", () => {
  const report = (fields) => ({ tenant_id: "t1", answer: "yes", ...fields });
  const tenant = (fields) => ws({ insurance: [report(fields)] }).tenants.find((row) => row.id === "t1");
  assert.equal(W.insuranceStatus(tenant({}), now), "proof_needed");
  assert.equal(W.insuranceStatus(tenant({ proof_path: "t1/proof" }), now), "pending");
  assert.equal(W.insuranceStatus(tenant({ answer: "unsure", prior_provider: "hemlane" }), now), "follow_up");
  assert.equal(W.insuranceStatus(tenant({ answer: "no" }), now), "no_coverage");
  assert.equal(W.insuranceStatus(tenant({ proof_path: "t1/proof", verified_expires_on: "2026-12-20" }), now), "expiring");
  assert.equal(W.insuranceStatus(tenant({ proof_path: "t1/proof", verified_expires_on: "2027-07-01" }), now), "current");
});
