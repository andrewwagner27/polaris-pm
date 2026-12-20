// Automatic late fees: the real fee rules on a throwaway Postgres (PGlite), and the morning job. Made-up tenants only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { assessLateFees, lateFeesDue } from "../api/_lib/lateFees.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const T = { a: "00000000-0000-0000-0000-0000000001a1", b: "00000000-0000-0000-0000-0000000001a2", solo: "00000000-0000-0000-0000-0000000001a3" };
const LEASE = "00000000-0000-0000-0000-0000000002a0";

test("late fee rules", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } }); t.after(() => db.close());
  await db.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window"]) await db.exec(mig(m));
  const val = async (sql) => (await db.query(`select (${sql}) as v`)).rows[0].v;
  await db.exec("create or replace function public.a2_today() returns date language sql stable as $$ select date '2027-01-06' $$;");
  await db.exec(read("./db/fixture.sql"));
  await db.exec(`delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all;
    update recurring_charges set start_date='2027-01-01', end_date=null;
    begin; set local role service_role; select * from a2_generate_charges('2027-01-01'); commit;`);
  const exempt = (who) => db.exec(`alter table a2_late_fee_exemptions disable trigger all; insert into a2_late_fee_exemptions select (jsonb_populate_record(null::a2_late_fee_exemptions, jsonb_build_object('id',gen_random_uuid(),'tenant_id','${who}','due_from','2027-01-01','reason','test','authorized_by',gen_random_uuid(),'authorized_at',now()))).*`);
  // Each case runs in a transaction that is thrown away.
  const asOf = async (d) => { await db.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$; set local role service_role`); const r = (await db.query("select * from a2_assess_late_fees()")).rows; await db.exec("reset role"); return Object.fromEntries(r.map((x) => [x.tenant_id === T.solo ? "solo" : "home", x.outcome])); };
  const kase = (name, fn) => t.test(name, async () => { await db.exec("begin"); try { await fn(); } finally { await db.exec("rollback"); } });
  const watch = () => val("select count(*)::int from tenants where eviction_watch");

  await kase("before the change: one exemption exempts everyone, and a fee flags eviction watch", async () => {
    assert.equal((await asOf("2027-01-06")).solo, "late fee charged"); assert.ok(await watch() > 0);
    await db.exec("rollback; begin"); await exempt(T.solo);
    assert.deepEqual(await asOf("2027-01-06"), { solo: "exempt", home: "exempt" });
  });
  await db.exec(mig("STAGED_20261219220000_late_fee_fixes"));

  await kase("one $50 fee per unpaid rent, one for a shared home, never twice, no eviction watch", async () => {
    assert.deepEqual(await asOf("2027-01-06"), { solo: "late fee charged", home: "late fee charged" });
    await asOf("2027-01-07"); await asOf("2027-01-31");
    assert.deepEqual((await db.query("select amount_cents::int c, count(*)::int n from tenant_charges where source='late_fee' group by 1")).rows, [{ c: 5000, n: 2 }]);
    assert.equal(await watch(), 0);
  });
  await kase("an exemption covers only that tenant; a roommate's covers the shared home", async () => {
    await exempt(T.solo); assert.deepEqual(await asOf("2027-01-06"), { solo: "exempt", home: "late fee charged" });
    await db.exec("rollback; begin"); await exempt(T.b); assert.deepEqual(await asOf("2027-01-06"), { solo: "late fee charged", home: "exempt" });
  });
  await kase("a processing bank payment is waited for, then charged only if it fails", async () => {
    await db.exec(`insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, stripe_payment_intent_id, source, category, origin, created_at)
      select '${T.a}', unit_id, '${LEASE}', 150000, 'pending', 'pi_x', 'ach', 'Rent', 'tenant_pay_rent', '2027-01-05T15:00Z' from tenants where id='${T.a}'`);
    assert.equal((await asOf("2027-01-06")).home, "deferred: payment in progress");
    await db.exec("update payments set status='failed' where stripe_payment_intent_id='pi_x'");
    assert.deepEqual(await asOf("2027-01-08"), { home: "late fee charged" });
  });
  await kase("a waived fee is not added again", async () => {
    await asOf("2027-01-06"); await db.exec("update tenant_charges set voided_at=now(), void_reason='waived', voided_by=gen_random_uuid() where source='late_fee'");
    const again = (await db.query("select outcome from a2_assess_late_fees_at('2027-01-09', false)")).rows;   // the landlord's button: a full run
    assert.deepEqual(again.map((x) => x.outcome), ["already charged", "already charged"]); assert.equal(await val("select count(*)::int from tenant_charges where source='late_fee' and voided_at is null"), 0);
  });
});

test("the morning job waits for January 6, then e-mails the household and management", async () => {
  for (const [at, due] of [["2026-12-20T12:00Z", false], ["2027-01-05T12:00Z", false], ["2027-01-06T04:00Z", false], ["2027-01-06T12:00Z", true], ["2027-01-31T12:00Z", true], ["2027-02-05T12:00Z", false], ["2027-02-06T12:00Z", true]]) assert.equal(lateFeesDue(new Date(at)).due, due, at);
  const people = { t1: { id: "t1", name: "Ana Sample", email: "ana@example.test", user_id: "u1", archived: false, units: { unit_number: "4" } }, t2: { id: "t2", name: "Ben <b>", email: "ben@example.test", user_id: "u2", archived: false } };
  const make = (rows, error = null) => { const calls = []; return { calls, rpc: async (n) => { calls.push(n); return { data: rows, error }; },
    from: (table) => { const q = { select: () => q, eq: () => table === "lease_tenants" ? Promise.resolve({ data: [{ tenants: people.t1 }, { tenants: people.t2 }] }) : q, maybeSingle: async () => ({ data: table === "tenants" ? people.t1 : { amount_cents: 5000, lease_id: "L" } }) }; return q; } }; };
  const fee = { tenant_id: "t1", tenant_name: "Ana Sample", rent_due_date: "2027-01-01", rent_open_cents: 120000, outcome: "late fee charged", fee_charge_id: "f1" };
  const go = async (db, at = "2027-01-06T12:00Z", ok = () => true) => { const sent = []; const out = await assessLateFees({ db, to: ["boss@example.test"], now: new Date(at), send: async (m) => { sent.push(m); return { ok: ok(m) }; } }); return { sent, out }; };

  const early = make([fee]); assert.equal((await go(early, "2026-12-20T12:00Z")).out.status, "not_due"); assert.deepEqual(early.calls, [], "nothing is checked or charged before the start");
  const a = await go(make([fee, { tenant_name: "Cal", outcome: "deferred: payment in progress" }, { outcome: "already charged" }]));
  assert.deepEqual(a.sent.map((m) => String(m.to)), ["ana@example.test", "ben@example.test", "boss@example.test"]);
  assert.match(a.sent[0].text, /January 1 .*\$50\.00[\s\S]*\$1,200\.00[\s\S]*late fee together in Modus[\s\S]*one fee for your whole home/);
  assert.doesNotMatch(a.sent[1].html, /<b>/); assert.equal(new Set(a.sent.map((m) => m.idempotencyKey)).size, 3);
  assert.match(a.sent[2].text, /Unit 4, Ana Sample: \$50\.00 added[\s\S]*Cal: no fee yet[\s\S]*void it/);
  const b = await go(make([fee]), undefined, (m) => m.to !== "ben@example.test"); assert.match(b.sent.at(-1).text, /Not e-mailed.*Ben/);
  const c = await go(make(null, { message: "down" })); assert.equal(c.out.status, "failed"); assert.match(c.sent[0].subject, /could not be checked/);
  assert.deepEqual((await go(make([{ outcome: "already charged" }]))).sent, [], "a quiet day sends nothing");
  const cron = read("../api/cron.js"); // Only the scheduled run charges fees; the landlord's "send recap now" does not.
  const gated = cron.slice(cron.indexOf("if (hasCronSecret(req)) {"), cron.indexOf("await runSafetySweeps(")); assert.match(gated, /\n    await assessLateFees\(/); assert.equal(cron.match(/await assessLateFees\(/g).length, 1);
});
