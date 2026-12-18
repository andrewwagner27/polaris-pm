// Paying rent at the end of the month, on a throwaway Postgres (PGlite) running the repo's real billing functions:
// rent opens 10 days early, is billed once, and is created before tenants need it. Made-up tenants only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createUpcomingRent, upcomingRentDate } from "../api/_lib/upcomingRent.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const T = { a: "00000000-0000-0000-0000-0000000001a1", b: "00000000-0000-0000-0000-0000000001a2" };

async function setup() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary",
    "20261204000000_fix_14day_pending_window"]) await db.exec(mig(m)).catch((e) => { throw new Error(`${m}: ${e.message}`); });
  return db;
}

test("rent readiness", async (t) => {
  const db = await setup();
  t.after(() => db.close());
  const val = async (sql) => (await db.query(`select (${sql}) as v`)).rows[0].v;
  const today = (d) => db.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$;`);
  const due = (who = T.a) => val(`select a2_pay_rent_internal('${who}')`);
  const generate = (d) => db.exec(`begin; set local role service_role; select * from a2_generate_charges('${d}'); commit;`);
  await db.exec(read("./db/fixture.sql"));
  assert.ok(await val("select count(*) from recurring_charges where lease_id is not null") > 0);
  await db.exec(`delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all;
    update recurring_charges set start_date='2026-12-01', end_date=null`);

  await t.test("a schedule that starts in December bills two months on 1 January; starting in January bills one", async () => {
    const months = async () => (await db.query("select distinct period from tenant_charges where lease_id is not null order by 1")).rows.map((r) => r.period);
    await today("2027-01-01"); await db.exec("begin"); await db.exec("set local role service_role; select * from a2_generate_charges(null)");
    assert.deepEqual(await months(), ["2026-12", "2027-01"]); await db.exec("rollback");
    await db.exec("update recurring_charges set start_date='2027-01-01'");
    await generate("2027-01-01"); await generate("2027-01-01");
    assert.deepEqual(await months(), ["2027-01"]);
    assert.equal(Number(await val("select count(*) from tenant_charges where lease_id is not null")), 1);
  });

  await t.test("before the change, January rent cannot be paid on 31 December", async () => {
    await today("2026-12-31"); assert.equal((await due()).payable_cents, 0);
  });

  await t.test("after it, rent opens 10 days early for every roommate and is not past due", async () => {
    await db.exec(mig("STAGED_20261218120000_pay_rent_early"));
    await today("2026-12-21"); assert.equal((await due()).payable_cents, 0);
    for (const d of ["2026-12-22", "2026-12-31", "2027-01-01"]) { await today(d);
      for (const who of [T.a, T.b]) { const r = await due(who); assert.equal(r.payable_cents, 150000, d); assert.equal(r.past_due_cents, 0, d); assert.equal(r.rent_lines.length, 1); } }
    await assert.rejects(db.exec(mig("STAGED_20261218120000_pay_rent_early")), /Already applied/); await db.exec("rollback");
  });

  await t.test("an early payment blocks a second one while processing, then settles January's rent", async () => {
    await today("2026-12-30");
    await db.exec(`insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, stripe_payment_intent_id, source, category, origin, created_at)
      select '${T.a}', unit_id, (select lease_id from lease_tenants where tenant_id='${T.a}'), 150000, 'pending', 'pi_early', 'ach', 'Rent', 'tenant_pay_rent', '2026-12-30T15:00Z' from tenants where id='${T.a}'`);
    for (const who of [T.a, T.b]) { const r = await due(who); assert.equal(r.payable_cents, 0); assert.equal(r.pending_cents, 150000); }
    await db.exec("update payments set status='paid', paid_at='2026-12-31T15:00Z' where stripe_payment_intent_id='pi_early'");
    for (const d of ["2026-12-31", "2027-01-01", "2027-01-05"]) { await today(d); const r = await due(T.b); assert.equal(r.payable_cents, 0, d); assert.equal(r.credit_waiting_cents, 0, d); }
  });
});

test("the morning job creates rent a month ahead, and tells management when it can't", async () => {
  assert.equal(upcomingRentDate(new Date("2026-12-18T12:00:00Z")), "2027-01-18");
  const calls = [], sent = [];
  const run = (result) => createUpcomingRent({ now: new Date("2026-12-18T12:00:00Z"), to: ["m@example.test"], send: async (m) => { sent.push(m); }, db: { rpc: async (...a) => { calls.push(a); return result; } } });
  assert.deepEqual(await run({ data: [{ outcome: "created" }, { outcome: "exists" }] }), { ok: true, created: 1 });
  assert.deepEqual(calls[0], ["a2_generate_charges", { p_as_of: "2027-01-18" }]); assert.equal(sent.length, 0);
  assert.equal((await run({ error: { message: "down" } })).ok, false); assert.equal(sent.length, 1); assert.match(sent[0].subject, /rent was not created/);
  const cron = read("../api/cron.js"); assert.ok(cron.indexOf("await createUpcomingRent(") < cron.indexOf("await runSafetySweeps("));
});
