// One Pay Rent payment covers rent, late fees and other charges due. The repo's real ledger SQL on a throwaway Postgres
// (PGlite); made-up tenants. Stripe's answers are simulated by the same row changes the webhook makes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const id = (n) => "00000000-0000-0000-0000-" + n.padStart(12, "0");
const A = id("1a1"), B = id("1a2"), SOLO = id("1a3"), LEASE = id("2a0"), USER = { [A]: id("a1"), [B]: id("a2"), [SOLO]: id("a3") };

test("Pay Rent covers everything due", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } }); t.after(() => db.close());
  await db.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window",
    "STAGED_20261203000000_co_tenant_ledger_receipts", "STAGED_20261218120000_pay_rent_early"]) await db.exec(mig(m)).catch((e) => { throw new Error(`${m}: ${e.message}`); });
  const val = async (sql) => (await db.query(`select (${sql}) as v`)).rows[0].v;
  const today = (d) => db.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$;`);
  await today("2027-01-08"); await db.exec(read("./db/fixture.sql"));
  await db.exec(`delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all;
    update recurring_charges set start_date='2027-01-01', end_date=null;
    begin; set local role service_role; select * from a2_generate_charges('2027-01-01'); commit;`);
  const fee = () => db.exec("set local role service_role; select * from a2_assess_late_fees(); reset role");
  let n = 0;
  const pay = async (who, cents) => { const pi = `pi_${++n}`; await db.exec(`insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, stripe_payment_intent_id, source, category, origin, created_at)
      select id, unit_id, (select lease_id from lease_tenants where tenant_id='${who}'), ${cents}, 'pending', '${pi}', 'ach', 'Rent', 'tenant_pay_rent', '2027-01-08T15:00Z' from tenants where id='${who}'`); return pi; };
  const settle = (pi) => db.exec(`update payments set status='paid', paid_at='2027-01-08T18:00Z' where stripe_payment_intent_id='${pi}'`);
  const due = async (who) => { const d = await val(`select a2_pay_rent_internal('${who}')`); return [d.payable_cents, d.total_payable_cents, d.pending_cents]; };
  const open = async (asOf = "2027-01-08") => Object.fromEntries((await db.query(`select coalesce(lease_id::text,tenant_id::text) k, cat, sum(open_cents)::int c from a2_open_charges_internal('${asOf}',null) group by 1,2 having sum(open_cents)>0`)).rows.map((r) => [(r.k === LEASE ? "home " : "solo ") + r.cat, r.c]));
  const balance = async (who) => { await db.exec(`set local request.jwt.claims='{"sub":"${USER[who]}","role":"authenticated"}'`); const r = (await db.query(`select balance_cents::int b from a2_tenant_ledger('${who}') order by seq desc limit 1`)).rows[0]?.b; await db.exec("set local request.jwt.claims='{}'"); return r; };
  const kase = (name, fn) => t.test(name, async () => { await db.exec("begin"); try { await fn(); } finally { await db.exec("rollback"); } });

  await kase("before the change: a recorded late-fee payment never clears a lease's fee", async () => {
    await fee(); await db.exec(`insert into payments (tenant_id,unit_id,amount_cents,status,source,category,paid_at,created_at) select id,unit_id,5000,'paid','manual','Late Fee','2027-01-08T15:00Z','2027-01-08T15:00Z' from tenants where id='${B}'`);
    assert.equal((await open())["home late fee"], 5000);
  });

  // Same answers as before wherever nothing crosses categories and no lease owns a non-rent charge.
  const before = (await db.query("select pg_get_functiondef('public.a2_applications(date,uuid)'::regprocedure) d")).rows[0].d;
  await db.exec(before.replace("public.a2_applications(", "public.old_applications("));
  await db.exec(mig("STAGED_20261220000000_pay_all_charges"));
  await kase("ordinary rent and offline payments give exactly the old answer (200 random histories)", async () => {
    let seed = 7; const rnd = (k) => (seed = (seed * 48271) % 2147483647) % k;
    for (let round = 0; round < 200; round++) {
      await db.exec("savepoint s"); const rows = [], pays = [];
      for (let i = 0; i < 1 + rnd(5); i++) { const who = [A, B, SOLO][rnd(3)], cat = ["Rent", "Late Fee", "Parking"][rnd(3)], c = 1000 * (1 + rnd(90)), d = 1 + rnd(8);
        rows.push(cat === "Rent" && who !== SOLO ? `(null,'${LEASE}','Rent',${c},'2027-01-0${d}','2027-01-0${d}','manual')` : `('${who}',null,'${cat}',${c},'2027-01-0${d}','2027-01-0${d}','manual')`); }
      for (let i = 0; i < 1 + rnd(5); i++) pays.push(`('${[A, B, SOLO][rnd(3)]}',${500 * (1 + rnd(200))},'paid','manual','${["Rent", "Late Fee", "Parking"][rnd(3)]}','2027-01-0${1 + rnd(8)}T15:00Z','2027-01-0${1 + rnd(8)}T15:00Z')`);
      await db.exec(`insert into tenant_charges (tenant_id,lease_id,category,amount_cents,charge_date,due_date,source) values ${rows}; insert into payments (tenant_id,amount_cents,status,source,category,paid_at,created_at) values ${pays}; update payments p set unit_id=t.unit_id from tenants t where t.id=p.tenant_id and p.unit_id is null`);
      for (const arg of ["null", `'${B}'`]) { const q = (f) => db.query(`select to_jsonb(x)::text j from ${f}('2027-01-08',${arg}) x order by 1`).then((r) => r.rows.map((z) => z.j)); assert.deepEqual(await q("a2_applications"), await q("old_applications"), `round ${round}`); }
      await db.exec("rollback to s");
    }
  });

  await kase("$1,500 rent + $50 fee: one payment, both cleared for both roommates, books still tie", async () => {
    await fee(); for (const who of [A, B]) assert.deepEqual(await due(who), [150000, 155000, 0]);
    const pi = await pay(A, 155000); assert.equal(await val("select sum(amount_cents)::int from payment_application_pins"), 5000);
    for (const who of [A, B]) assert.deepEqual(await due(who), [0, 0, 155000], "nobody can pay it twice while it clears");
    assert.equal((await open())["home rent"], 150000, "not applied until it settles");
    await settle(pi); const o = await open(); assert.ok(!o["home rent"] && !o["home late fee"]);
    for (const who of [A, B]) { assert.deepEqual(await due(who), [0, 0, 0]); assert.equal(await balance(who), 0); }
    const x = (await db.query(`select sum(amount_cents)::int s, count(*) filter (where charge_id is null)::int credit from a2_applications('2027-01-08',null) where payment_id is not null`)).rows[0];
    assert.deepEqual(x, { s: 155000, credit: 0 });
    // Next month starts clean: February's payment is not pulled back to January's fee.
    await db.exec("set local role service_role; select * from a2_generate_charges('2027-02-01'); reset role"); await today("2027-02-01");
    const feb = await open("2027-02-01"); assert.equal(feb["home rent"], 150000); assert.equal(feb["home late fee"], undefined);
  });
  await kase("a failed or returned payment brings back the rent and the fee", async () => {
    await fee(); let pi = await pay(A, 155000); await db.exec(`update payments set status='failed' where stripe_payment_intent_id='${pi}'`); assert.deepEqual(await due(B), [150000, 155000, 0]);
    pi = await pay(B, 155000); await settle(pi); await db.exec(`insert into payment_returns (payment_id, kind, amount_cents, returned_on, reason) select id,'ach_return',amount_cents,'2027-01-08','R01' from payments where stripe_payment_intent_id='${pi}'`);
    const o = await open(); assert.equal(o["home rent"], 150000); assert.equal(o["home late fee"], 5000);
  });
  await kase("a partial payment goes to rent first; the rest can be paid after", async () => {
    await fee(); const one = await pay(A, 100000); assert.equal(await val("select count(*)::int from payment_application_pins"), 0); assert.deepEqual(await due(B), [50000, 55000, 100000]);
    const two = await pay(B, 55000); assert.deepEqual(await due(A), [0, 0, 155000]); await settle(two); await settle(one);
    const o = await open(); assert.ok(!o["home rent"] && !o["home late fee"]); assert.equal(await balance(A), 0); assert.equal(await balance(B), 0);
  });
  await kase("a fee paid outside Modus clears for the whole home", async () => {
    await fee(); await settle(await pay(A, 150000));
    await db.exec(`insert into payments (tenant_id,unit_id,amount_cents,status,source,category,paid_at,created_at) select id,unit_id,5000,'paid','manual','Late Fee','2027-01-08T15:00Z','2027-01-08T15:00Z' from tenants where id='${B}'`);
    assert.equal((await open())["home late fee"], undefined); assert.equal(await balance(A), 0); assert.equal(await balance(B), 0);
  });
  await kase("waiving a fee that was already paid leaves a $50 credit", async () => {
    await fee(); await settle(await pay(A, 155000)); await db.exec("update tenant_charges set voided_at='2027-01-08T19:00Z', void_reason='waived', voided_by=gen_random_uuid() where source='late_fee' and lease_id is not null");
    assert.equal(await balance(B), -5000); assert.deepEqual(await due(A), [0, 0, 0]);
  });
  await kase("one-off parking is included; something not due yet is not", async () => {
    const add = (cat, c, d) => db.exec(`insert into tenant_charges (tenant_id,unit_id,category,amount_cents,charge_date,due_date,source) select id,unit_id,'${cat}',${c},'${d}','${d}','manual' from tenants where id='${SOLO}'`);
    await add("Parking", 5000, "2027-01-03"); await add("Utilities", 2500, "2027-01-03"); await add("Parking", 7000, "2027-01-20");
    assert.deepEqual(await due(SOLO), [90000, 97500, 0]); await settle(await pay(SOLO, 97500));
    assert.deepEqual(await open(), { "home rent": 150000 });
  });
  await kase("if the split fails, the payment is still recorded and flagged", async () => {
    await fee(); await db.exec("alter table payment_application_pins add constraint broken check (amount_cents < 0) not valid"); await pay(A, 155000);
    assert.equal(await val("select count(*)::int from payments where status='pending'"), 1); assert.equal(await val("select count(*)::int from posting_exceptions where code='pay_rent_split_failed'"), 1);
  });
});
