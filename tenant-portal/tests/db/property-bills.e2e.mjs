// tests/db/property-bills.e2e.mjs: insurance and property tax bills (STAGED_20261223010000_property_bills) on a real
// Postgres with the full migration chain (tests/db/full-chain-up.sh). Signed-in users are simulated the way PostgREST
// does it (role authenticated + JWT claims), so the real access rules apply. Made-up data; local only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const env = { ...process.env, PGHOST: "localhost", PGPORT: process.env.PGPORT || "55432", PGUSER: "postgres", PGPASSWORD: process.env.PGPASSWORD || "postgres", PGDATABASE: "modus_e2e" };
const psql = (sql) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const as = (uid, sql) => psql(`begin; set local request.jwt.claims='{"sub":"${uid}","role":"authenticated"}'; set local role authenticated; ${sql}; commit;`).split("\n").filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET")[0];
const fails = (fn) => { try { fn(); return null; } catch (e) { return String(e.stderr || e.message); } };

const LANDLORD = randomUUID(), TENANT = randomUUID();
let PROP;
before(() => {
  assert.equal(psql("select to_regclass('public.property_bills') is not null"), "t", "run tests/db/full-chain-up.sh first");
  psql(`insert into profiles (id, role) values ('${LANDLORD}', 'landlord'), ('${TENANT}', 'tenant')`);
  PROP = psql("select id from properties order by id limit 1");
});
const addBill = (extra = "") => as(LANDLORD, `insert into property_bills (property_id, kind, name, provider, reference, amount_cents, next_due, frequency, coverage_ends, pay_url)
  values ('${PROP}', 'insurance', 'Building insurance', 'Acme Mutual', 'POL-1', 240000, '2026-12-15', 'annual', '2027-01-15', 'https://pay.example.com') ${extra} returning id`);

test("management adds a bill; tenants can't see, add or pay one", () => {
  const id = addBill();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(as(TENANT, "select count(*) from property_bills"), "0");
  assert.match(fails(() => as(TENANT, `insert into property_bills (property_id, kind, name, next_due) values ('${PROP}', 'insurance', 'x', '2027-01-01')`)), /row-level security/);
  assert.match(fails(() => as(TENANT, `select property_bill_mark_paid('${id}', '2026-12-20', 240000)`)), /Only management/);
  assert.match(fails(() => psql(`begin; set local role anon; select count(*) from property_bills; commit;`)), /permission denied/);
});

test("mark paid: one expense in the books, the bill moves to next year, and the same due date can't be paid twice", () => {
  const id = addBill();
  const before = Number(psql("select count(*) from expenses"));
  const r = JSON.parse(as(LANDLORD, `select property_bill_mark_paid('${id}', '2026-12-20', 240000)`));
  assert.equal(r.paid_due, "2026-12-15"); assert.equal(r.next_due, "2027-12-15");
  assert.equal(Number(psql("select count(*) from expenses")), before + 1);
  assert.equal(psql(`select category || '|' || amount || '|' || paid_at || '|' || vendor_name from expenses where id = '${r.expense_id}'`), "Insurance|2400.00|2026-12-20|Acme Mutual");
  assert.equal(psql(`select next_due from property_bills where id = '${id}'`), "2027-12-15");
  assert.equal(psql(`select count(*) from posting_exceptions where source_id = '${r.expense_id}' and resolved_at is null`), "0", "the expense reached the books");
  // The next due date can be paid once; a second attempt for it is refused and adds no expense.
  as(LANDLORD, `select property_bill_mark_paid('${id}', '2026-12-21', 240000)`);
  const n = psql("select count(*) from expenses");
  assert.match(fails(() => as(LANDLORD, `update property_bills set next_due = '2027-12-15' where id = '${id}'; select property_bill_mark_paid('${id}', '2026-12-21', 240000)`)), /already marked paid/);
  assert.equal(psql("select count(*) from expenses"), n);
});

test("property tax posts to Property Taxes; a one-time bill is archived once paid", () => {
  const id = as(LANDLORD, `insert into property_bills (property_id, kind, name, amount_cents, next_due, frequency) values ('${PROP}', 'property_tax', 'Supplemental tax', 50000, '2026-12-01', 'once') returning id`);
  const r = JSON.parse(as(LANDLORD, `select property_bill_mark_paid('${id}', '2026-12-20', 50000)`));
  assert.equal(r.next_due, null);
  assert.equal(psql(`select category from expenses where id = '${r.expense_id}'`), "Property Taxes");
  assert.equal(psql(`select archived_at is not null from property_bills where id = '${id}'`), "t");
  assert.match(fails(() => as(LANDLORD, `select property_bill_mark_paid('${id}', '2026-12-20', 50000)`)), /Bill not found/);
});

test("bad input is refused", () => {
  const id = addBill();
  assert.match(fails(() => as(LANDLORD, `select property_bill_mark_paid('${id}', '2030-01-01', 100)`)), /future/);
  assert.match(fails(() => as(LANDLORD, `select property_bill_mark_paid('${id}', '2026-12-20', 0)`)), /amount/);
  assert.match(fails(() => as(LANDLORD, `insert into property_bills (property_id, kind, name, next_due, pay_url) values ('${PROP}', 'property_tax', 'Tax', '2027-01-31', 'javascript:alert(1)')`)), /check constraint/);
  assert.match(fails(() => as(LANDLORD, `insert into property_bills (property_id, kind, name, next_due) values ('${PROP}', 'car', 'x', '2027-01-31')`)), /check constraint/);
});

test("repeat schedules", () => {
  assert.equal(psql("select property_bill_next_due('2026-03-31', 'quarterly')"), "2026-06-30");
  assert.equal(psql("select property_bill_next_due('2026-07-01', 'semiannual')"), "2027-01-01");
  assert.equal(psql("select property_bill_next_due('2026-01-15', 'monthly')"), "2026-02-15");
  assert.equal(psql("select property_bill_next_due('2026-01-15', 'once') is null"), "t");
});
