// Owner controls for the first rent cycle (STAGED_20261229000000): the review list, the daily rent check, the pause switch,
// rental credits on a shared lease, and a privacy rollback that can't be run by accident. Made-up data on a throwaway Postgres.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { describeItem, itemLine, reasonText } from "../src/lib/moneyItems.js";
import { compareWithStripe, saveComparison } from "../api/_lib/stripeCompare.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const OWNER = "00000000-0000-0000-0000-00000000aa01", LEASE = "00000000-0000-0000-0000-0000000002a0", A = "00000000-0000-0000-0000-0000000001a1", UNIT = "00000000-0000-0000-0000-000000000012";

test("the controls, on the real money rules", async (t) => {
  const pg = new PGlite({ extensions: { pgcrypto } }); t.after(() => pg.close());
  await pg.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window"]) await pg.exec(mig(m));
  const day = (d) => pg.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$;`);
  await day("2026-12-28"); await pg.exec(read("./db/fixture.sql"));
  await pg.exec("alter table recurring_charges add column if not exists day_of_month int");
  await pg.exec(mig("STAGED_20261226000000_rent_reliability").match(/create or replace function public\.late_fee_reaches[\s\S]*?\n\$\$;/)[0]);
  // Stand-ins for the parts of the earlier releases this one builds on.
  await pg.exec(`create function public.unsettled_rent_cents(uuid,uuid,date) returns bigint language sql stable as $$ select 0::bigint $$;
    create schema if not exists modus_alerts; create table if not exists modus_alerts.jobs(kind text, state text, created_at timestamptz default now());
    alter table payment_idempotency_tokens add column if not exists submission_id uuid, add column if not exists prior_submissions uuid[] not null default '{}', add column if not exists amount_cents bigint;
    alter table payments add column if not exists owner_stripe_account text, add column if not exists failure_reason text;
    create function public.lease_current_for_tenant(uuid) returns uuid language sql stable as $$ select lease_id from lease_tenants where tenant_id = $1 limit 1 $$;
    create function public.begin_payment_submission(uuid,uuid,uuid,bigint,text,text,text) returns jsonb language sql as $$ select '{"outcome":"new"}'::jsonb $$;`);
  await assert.rejects(pg.exec(mig("STAGED_20261229000000_january_controls")), /morning_checks first/); await pg.exec("rollback");
  await pg.exec(mig("STAGED_20261228000000_morning_checks"));
  await pg.exec(mig("STAGED_20261229000000_january_controls"));
  await pg.exec(`insert into profiles(id, role, email) values ('${OWNER}','landlord','landlord@test.invalid') on conflict (id) do update set role='landlord'`);
  const as = (claims, role) => async (sql) => { await pg.exec("begin"); try { await pg.exec(`select set_config('request.jwt.claims','${JSON.stringify(claims)}',true), set_config('request.jwt.claim.sub','${claims.sub || ""}',true), set_config('request.jwt.claim.role','${role}',true); set local role ${role}`); const r = (await pg.query(sql)).rows; await pg.exec("commit"); return r; } catch (e) { await pg.exec("rollback"); throw e; } };
  const owner = as({ sub: OWNER, role: "authenticated" }, "authenticated"), service = as({ role: "service_role" }, "service_role"), tenant = as({ sub: "00000000-0000-0000-0000-0000000000a1", role: "authenticated" }, "authenticated");
  await pg.exec(`delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all; update recurring_charges set start_date='2027-01-01', end_date=null;`);

  await t.test("a rental credit lowers the rent of a home on a shared lease", async () => {
    await owner(`select a3_issue_rental_credit('${A}', 20000, 'Fictional', '2027-01-01')`);
    await service("select * from a2_generate_charges('2027-01-01')"); await day("2027-01-02");
    const open = (await pg.query(`select open_cents::int n from a2_open_charges_internal('2027-01-02', null) where lease_id='${LEASE}' and cat='rent'`)).rows;
    assert.deepEqual(open.map((r) => r.n), [130000]);
  });
  await t.test("only the owner or the server can read the lists or use the switch", async () => {
    for (const q of ["select * from money_items_to_review()", "select rent_position('2027-01')", "select money_check_latest()", "select online_payments_status()", "select set_online_payments_paused(true,'a reason')", "select * from money_check_results", "select * from online_payments_pause"])
      await assert.rejects(tenant(q), /not authorized|permission denied/, q);
    await assert.rejects(owner("select begin_payment_submission_unpaused(null,null,null,1,'','','')"), /permission denied/);
    await assert.rejects(service("select begin_payment_submission_unpaused(null,null,null,1,'','','')"), /permission denied/, "nothing can go around the switch");
  });
  await t.test("the pause refuses new payments only", async () => {
    const sub = "00000000-0000-4000-8000-000000000001", begin = (s, l = LEASE) => service(`select begin_payment_submission('${A}','${l}','${s}',100000,'pm','cus','c') j`).then((r) => r[0].j.outcome);
    assert.equal(await begin(sub), "new");
    await assert.rejects(owner("select set_online_payments_paused(true, ' x ')"), /short reason/);
    await owner("select set_online_payments_paused(true, 'Fictional problem')"); assert.equal(await begin(sub), "paused");
    assert.equal((await service(`select * from acquire_payment_token('${A}','x','${LEASE}')`)).length, 0, "older pages get no slot either");
    await pg.exec(`insert into payment_idempotency_tokens(tenant_id,context,status,lease_id,submission_id,amount_cents) values ('${A}','x','pending','${LEASE}','${sub}',100000)`);
    assert.equal(await begin(sub), "new", "the same payment still gets its answer");
    assert.equal(await begin("00000000-0000-4000-8000-000000000002"), "new", "a home with an unconfirmed payment is still settled, not turned away");
    await assert.rejects(pg.exec(mig("ROLLBACK_STAGED_20261229000000_january_controls")), /payments are paused/); await pg.exec("rollback");
    await owner("select set_online_payments_paused(false, 'Fixed it')"); await pg.exec("delete from payment_idempotency_tokens");
    assert.equal((await pg.query("select count(*)::int n from online_payments_pause")).rows[0].n, 2, "each change is kept");
  });
  await t.test("a failed payment stays listed until something newer replaces it", async () => {
    const add = (id, status, d) => pg.exec(`alter table payments disable trigger all; insert into payments(id,tenant_id,unit_id,lease_id,amount_cents,status,category,source,stripe_payment_intent_id,created_at,failure_reason) values ('${id}','${A}','${UNIT}','${LEASE}',130000,'${status}','Rent','stripe','pi_${id.slice(-3)}','${d}','insufficient_funds'); alter table payments enable trigger all`);
    await add("00000000-0000-4000-8000-000000000101", "failed", "2026-12-20T12:00Z");
    const [r] = await owner("select * from money_items_to_review()"); assert.equal(r.item, "failed"); assert.equal(r.unit_number, "12"); assert.match(itemLine(r), /Unit 12: a \$1,300\.00 payment did not go through.*not enough money/);
    await add("00000000-0000-4000-8000-000000000102", "pending", "2027-01-01T12:00Z");
    assert.ok(!(await owner("select * from money_items_to_review()")).some((x) => x.item === "failed"));
    const p = (await owner("select rent_position('2027-01') j"))[0].j;
    assert.deepEqual([p.failed_cents, p.pending_cents, p.submitted_online_cents], [130000, 130000, 260000]);
    const u = p.units.find((x) => x.unit === "12"); assert.deepEqual([u.owed_cents, u.unpaid_cents, u.pending_cents], [150000, 130000, 130000]);
    await assert.rejects(owner("select rent_position('January')"), /looks like 2027-01/);
  });
  await t.test("a returned payment is listed until it is paid again, even after the next month's rent is added", async () => {
    await pg.exec(`alter table payments disable trigger all; delete from payments; insert into payments(id,tenant_id,unit_id,lease_id,amount_cents,status,category,source,stripe_payment_intent_id,paid_at,created_at) values ('00000000-0000-4000-8000-000000000201','${A}','${UNIT}','${LEASE}',130000,'returned','Rent','stripe','pi_201','2027-01-02T12:00Z','2027-01-01T12:00Z'); alter table payments enable trigger all;
      alter table payment_returns disable trigger all; insert into payment_returns(payment_id,amount_cents,returned_on,kind,reason,created_at) values ('00000000-0000-4000-8000-000000000201',130000,'2027-01-02','ach_return','insufficient_funds','2027-01-05T12:00Z'); alter table payment_returns enable trigger all`);
    const items = async () => (await owner("select * from money_items_to_review()")).map((x) => x.item);
    assert.ok((await items()).includes("returned"));
    await pg.exec(`alter table payments disable trigger all; insert into payments(tenant_id,unit_id,lease_id,amount_cents,status,category,source,paid_at,created_at) values ('${A}','${UNIT}','${LEASE}',130000,'paid','Rent','manual','2027-01-06T12:00Z','2027-01-06T12:00Z'); alter table payments enable trigger all`);
    await pg.exec(`insert into tenant_charges(lease_id,unit_id,category,amount_cents,charge_date,due_date,period,source) values ('${LEASE}','${UNIT}','Rent',150000,'2027-01-02','2027-02-01','2027-02','manual')`);
    assert.ok((await pg.query(`select home_owes_cents('${A}','${LEASE}')::int n`)).rows[0].n > 0, "the home owes again, for something newer");
    assert.ok(!(await items()).includes("returned"));
  });
  await t.test("a return the bank gave back: paid again, books reversed, kept in the history, and an old message can't undo it", async () => {
    const P = "00000000-0000-4000-8000-000000000301", ret = "insert into payment_returns(payment_id,amount_cents,returned_on,kind,reason,stripe_dispute_id) values ('" + P + "',150000,'2027-01-05','dispute','fraudulent','dp_301')";
    const st = async () => (await pg.query("select status from payments where id='" + P + "'")).rows[0].status, n = async (q) => Number((await pg.query(q)).rows[0].n);
    await pg.exec("alter table payment_returns disable trigger all; delete from payment_returns; alter table payment_returns enable trigger all; alter table payments disable trigger all; delete from payments; alter table payments enable trigger all");
    await pg.exec("insert into payments(id,tenant_id,unit_id,lease_id,amount_cents,status,category,source,stripe_payment_intent_id,paid_at,created_at) values ('" + P + "','" + A + "','" + UNIT + "','" + LEASE + "',150000,'paid','Rent','stripe','pi_301','2027-01-02T12:00Z','2027-01-01T12:00Z')");
    await pg.exec(ret); assert.equal(await st(), "returned");
    await assert.rejects(owner("select undo_payment_return('" + P + "','dp_301',now())"), /permission denied|not authorized/); await assert.rejects(pg.exec("delete from payment_returns"));
    const win = () => service("select undo_payment_return('" + P + "','dp_301',now()) r").then((r) => r[0].r);
    assert.equal(await win(), "undone"); assert.equal(await win(), "already"); assert.equal(await st(), "paid");
    await pg.exec(ret); assert.equal(await n("select count(*) n from payment_returns"), 0, "a late copy of the old message is not recorded"); assert.equal(await st(), "paid");
    assert.equal(await n("select count(*) n from payment_returns_undone where original->>'reason'='fraudulent'"), 1);
    assert.ok((await owner("select item from money_items_to_review()")).some((r) => r.item === "return_undone"));
    assert.match(itemLine({ item: "return_undone", unit_number: "12", amount_cents: 150000, owner_share_cents: 142500, since: "2027-01-06T12:00Z" }), /gave back a \$1,500\.00 payment.*\$1,425\.00.*theirs again.*second time/);
    assert.match(itemLine({ item: "amount_differs", unit_number: "12", amount_cents: 140000, reason: "150000", since: "2027-01-06T12:00Z" }), /collected \$1,400\.00, not \$1,500\.00/);
  });
  await t.test("rolling back restores what was there", async () => {
    await pg.exec(mig("ROLLBACK_STAGED_20261229000000_january_controls"));
    assert.equal((await service(`select begin_payment_submission('${A}','${LEASE}',null,1,'','','') j`))[0].j.outcome, "new");
    assert.equal((await pg.query("select to_regprocedure('public.money_items_to_review()') f")).rows[0].f, null);
  });
  await t.test("it can be applied again after a rollback, and the record of undone returns is still there", async () => {
    await pg.exec("insert into payment_returns_undone(stripe_dispute_id, payment_id, undone_at) select 'dp_kept', id, now() from payments limit 1");
    await pg.exec(mig("STAGED_20261229000000_january_controls"));
    assert.equal((await owner("select count(*)::int n from payment_returns_undone where stripe_dispute_id='dp_kept'"))[0].n, 1);
    const guard = (await pg.query("select pg_get_functiondef('public.a3_return_guard()'::regprocedure) d")).rows[0].d;
    assert.equal(guard.split("payment_returns_undone").length, 2, "the guard is changed once, not twice");
  });
});

test("the privacy rollback stops unless the owner decided to expose the notes", async (t) => {
  const pg = new PGlite(); t.after(() => pg.close());
  await assert.rejects(pg.exec(mig("ROLLBACK_STAGED_20261225000000_management_only_data")), /tenants read private notes again/);
});

describe("wording", () => {
  test("no item suggests paying again while the bank hasn't answered", () => { const d = describeItem({ item: "slow", unit_number: "4", amount_cents: 1000 }); assert.match(d.action, /Don't ask the tenant to pay again/); });
  test("an unknown reason is still readable", () => { assert.equal(reasonText("some_new_code"), "some new code"); assert.equal(reasonText(null), ""); });
});

describe("the owner's Stripe account (read-only)", () => {
  const good = { charges_enabled: true, payouts_enabled: true, capabilities: { transfers: "active" }, requirements: {} };
  const run = async (account, payouts = []) => {
    const methods = [], db = { from: (n) => { const q = { select: () => q, eq: () => q, gte: () => q, is: () => q, not: () => q, in: () => q, then: (ok) => ok({ data: n === "landlords" ? [{ stripe_account_id: "acct_x" }] : [], error: null }) }; return q; } };
    const fetchImpl = async (u, o = {}) => { methods.push(o.method || "GET"); const j = /\/accounts\//.test(u) ? account : /\/payouts/.test(u) ? { data: payouts } : { data: [] }; return { ok: true, status: 200, json: async () => j }; };
    const r = await compareWithStripe({ db, secretKey: "sk_test_x", fetchImpl }); assert.ok(methods.every((m) => m === "GET")); return r.lines;
  };
  test("nothing wrong, nothing said", async () => assert.deepEqual(await run(good), []));
  test("a restricted account", async () => assert.match((await run({ ...good, payouts_enabled: false }))[0], /restricted/));
  test("a payout the bank refused, until a later one works", async () => {
    const failed = { id: "po_1", amount: 142500, status: "failed", failure_code: "could_not_process", created: 10 };
    assert.match((await run(good, [failed]))[0], /\$1,425\.00 payout to the owner's bank failed \(could not process\)/);
    assert.deepEqual(await run(good, [failed, { id: "po_2", amount: 1, status: "paid", created: 20 }]), []);
  });
  test("saving the result never stops the morning job", async () => { const e = console.error; console.error = () => {}; await saveComparison({ from: () => { throw new Error("down"); } }, { lines: [] }); console.error = e; });
});
