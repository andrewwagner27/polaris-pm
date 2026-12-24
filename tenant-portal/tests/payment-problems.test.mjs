// A payment Stripe refuses outright (STAGED_20261230000000): management hears about it, and a fault on our side never leads
// to an automatic late fee nobody decided on. Made-up data on a throwaway Postgres; no network.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { PLATFORM_CODES, TENANT_CODES, classifyRefusal, tenantWords, problemNotice } from "../supabase/functions/_shared/payment-problems.js";
import { paymentNotice } from "../supabase/functions/_shared/payment-emails.js";
import { describeItem, itemKey } from "../src/lib/moneyItems.js";
import { assessLateFees } from "../api/_lib/lateFees.js";
import { sendRentReminders, heldReminderEmail } from "../api/_lib/rentReminder.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`), THIS = "STAGED_20261230000000_payment_problems";
const OWNER = "00000000-0000-0000-0000-00000000aa01", LEASE = "00000000-0000-0000-0000-0000000002a0", A = "00000000-0000-0000-0000-0000000001a1", B = "00000000-0000-0000-0000-0000000001a2";

test("refused payments, on the real money rules", async (t) => {
  const pg = new PGlite({ extensions: { pgcrypto } }); t.after(() => pg.close());
  await pg.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window"]) await pg.exec(mig(m));
  const day = (d) => pg.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$;`);
  await day("2026-12-28"); await pg.exec(read("./db/fixture.sql"));
  const reliability = mig("STAGED_20261226000000_rent_reliability");
  await pg.exec("alter table recurring_charges add column if not exists day_of_month int");
  await pg.exec(reliability.match(/create or replace function public\.late_fee_reaches[\s\S]*?\n\$\$;/)[0] + reliability.match(/create or replace function public\.rent_is_past_due[\s\S]*?\n\$\$;/)[0]);
  // Stand-ins for the parts of the earlier releases this one builds on. The late-fee run is given the line it extends.
  await pg.exec(`create function public.unsettled_rent_cents(uuid,uuid,date) returns bigint language sql stable as $$ select 0::bigint $$;
    create schema if not exists modus_alerts; create table if not exists modus_alerts.jobs(kind text, state text, created_at timestamptz default now());
    create function modus_alerts.rent_due(tid uuid) returns boolean language plpgsql set search_path='' as $$ declare d jsonb; begin d=public.a2_pay_rent_internal(tid); return (d->>'payable_cents')::bigint>0; end $$;
    alter table payment_idempotency_tokens add column if not exists submission_id uuid, add column if not exists prior_submissions uuid[] not null default '{}', add column if not exists amount_cents bigint, add column if not exists resolution text, add column if not exists stripe_payment_intent_id text;
    alter table payments add column if not exists owner_stripe_account text, add column if not exists failure_reason text;
    create function public.lease_current_for_tenant(uuid) returns uuid language sql stable as $$ select lease_id from lease_tenants where tenant_id = $1 limit 1 $$;
    create function public.begin_payment_submission(uuid,uuid,uuid,bigint,text,text,text) returns jsonb language sql as $$ select '{"outcome":"new"}'::jsonb $$;`);
  await assert.rejects(pg.exec(mig(THIS)), /january_controls first/); await pg.exec("rollback");
  await pg.exec(mig("STAGED_20261228000000_morning_checks")); await pg.exec(mig("STAGED_20261229000000_january_controls"));
  const def = async (f) => (await pg.query(`select pg_get_functiondef('${f}'::regprocedure) d`)).rows[0].d;
  if (!(await def("public.a2_assess_late_fees_at(date,boolean)")).includes("unsettled_rent_cents")) {
    const src = (await def("public.a2_assess_late_fees_at(date,boolean)")).replace("        outcome := 'deferred: payment in progress';", "        -- unsettled_rent_cents\n        outcome := 'deferred: payment in progress';"); await pg.exec(src);
  }
  const fees0 = await def("public.a2_assess_late_fees_at(date,boolean)"), text0 = await def("modus_alerts.rent_due(uuid)");
  await pg.exec(mig(THIS));
  await pg.exec(`insert into profiles(id, role, email) values ('${OWNER}','landlord','landlord@test.invalid') on conflict (id) do update set role='landlord'`);
  const as = (claims, role) => async (sql) => { await pg.exec("begin"); try { await pg.exec(`select set_config('request.jwt.claims','${JSON.stringify(claims)}',true), set_config('request.jwt.claim.sub','${claims.sub || ""}',true), set_config('request.jwt.claim.role','${role}',true); set local role ${role}`); const r = (await pg.query(sql)).rows; await pg.exec("commit"); return r; } catch (e) { await pg.exec("rollback"); throw e; } };
  const owner = as({ sub: OWNER, role: "authenticated" }, "authenticated"), service = as({ role: "service_role" }, "service_role"), tenant = as({ sub: "00000000-0000-0000-0000-0000000000a1", role: "authenticated" }, "authenticated");
  await pg.exec("delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all; update recurring_charges set start_date='2027-01-01', end_date=null");
  await day("2027-01-02"); await service("select * from a2_generate_charges('2027-01-01')");
  const record = (ref, who, cat, code, at = "2027-01-02T15:00Z") => service(`select record_payment_problem('${ref}','${who}',150000,'${cat}','${code}',null,'${at}') j`).then((r) => r[0].j);
  const problems = async () => (await owner("select * from money_items_to_review()")).filter((r) => r.item.startsWith("problem"));
  const run = async (d) => { await day(d); await service("select * from a2_assess_late_fees()"); return (await pg.query(`select count(*)::int n from tenant_charges where source='late_fee' and lease_id='${LEASE}'`)).rows[0].n; };

  await t.test("one alert and one line for a home, however often and whoever tries", async () => {
    const first = await record("r1", A, "platform", "charge_exceeds_source_limit");
    assert.deepEqual([first.notify, first.unit, first.owner_email], [true, "12", "landlord@test.invalid"]);
    assert.equal((await record("r1", A, "platform", "charge_exceeds_source_limit")).notify, false, "the same attempt reported twice");
    assert.equal((await record("r2", B, "platform", "charge_exceeds_source_limit")).notify, false, "a roommate the same day");
    const [r, ...more] = await problems(); assert.equal(more.length, 0); assert.deepEqual([r.item, r.unit_number, Number(r.amount_cents), r.attempts], ["problem_platform", "12", 150000, 2]);
    assert.equal((await record("r3", "00000000-0000-0000-0000-0000000001a3", "tenant", "insufficient_funds")).notify, false, "the tenant's own bank is listed, not e-mailed");
  });
  await t.test("only management can read or decide, and only the server can record", async () => {
    for (const q of ["select * from payment_problem_history()", "select * from payment_problems", "select review_payment_problem(gen_random_uuid(),'tenant',null,'let me off')", `select record_payment_problem('x','${A}',1,'platform','x')`, `select rent_reminder_hold('${A}')`]) await assert.rejects(tenant(q), /not authorized|permission denied/, q);
    await assert.rejects(owner(`select record_payment_problem('x','${A}',1,'platform','x')`), /permission denied/);
  });
  await t.test("the reminder text is held for our problem and not for the tenant's bank", async () => {
    const hold = async (id) => (await service(`select rent_reminder_hold('${id}') h`))[0].h;
    assert.match(await hold(A), /refused/); assert.match(await hold(B), /refused/, "the whole home"); assert.equal(await hold("00000000-0000-0000-0000-0000000001a3"), null);
    assert.equal((await pg.query(`select modus_alerts.rent_due('${A}') r`)).rows[0].r, false);
  });
  await t.test("the fee waits for a decision, then for the extra time, and is never waived", async () => {
    assert.equal(await run("2027-01-06"), 0);
    await assert.rejects(pg.exec(mig(`ROLLBACK_${THIS}`)), /still needs a decision/); await pg.exec("rollback");
    const [{ problem_id }] = await problems();
    await assert.rejects(owner(`select review_payment_problem('${problem_id}','platform',null,'Our Stripe limit')`), /last day to pay/);
    assert.equal((await owner(`select review_payment_problem('${problem_id}','platform','2027-01-09','Our Stripe limit') n`))[0].n, 2);
    assert.equal((await problems()).filter((r) => r.unit_number === "12").length, 0);
    assert.equal(await run("2027-01-09"), 0); assert.equal(await run("2027-01-10"), 1); assert.equal(await run("2027-01-11"), 1);
    const [h] = (await owner("select * from payment_problem_history()")).filter((r) => r.unit_number === "12");
    assert.equal(h.decisions[0].note, "Our Stripe limit"); assert.equal(h.decisions[0].by, OWNER);
  });
  await t.test("a try that was already late, or refused by the tenant's bank, changes nothing", async () => {
    await pg.exec("delete from payment_problems"); await record("late", A, "platform", "account_invalid", "2027-01-08T15:00Z"); await record("bank", A, "tenant", "account_closed");
    assert.equal((await pg.query(`select late_fee_hold('${A}','${LEASE}','2027-01-01','2027-01-12') h`)).rows[0].h, null);
    await record("intime", A, "unknown", "new_code", "2027-01-05T23:00Z"); assert.match((await pg.query(`select late_fee_hold('${A}','${LEASE}','2027-01-01','2027-01-12') h`)).rows[0].h, /your decision/);
  });
  await t.test("money received afterwards settles it", async () => {
    await pg.exec(`alter table payments disable trigger all; insert into payments(tenant_id,lease_id,amount_cents,status,category,source,paid_at,created_at) values ('${A}','${LEASE}',150000,'paid','Rent','manual','2027-01-12T12:00Z','2027-01-12T12:00Z'); alter table payments enable trigger all`);
    assert.equal((await problems()).filter((r) => r.unit_number === "12").length, 0);
    assert.equal((await owner("select state from payment_problem_history()")).every((r) => r.state !== "open"), true);
  });
  await t.test("rolling back restores both functions exactly and keeps the record; it can be applied again", async () => {
    await assert.rejects(pg.exec(mig("ROLLBACK_STAGED_20261229000000_january_controls")), /payment_problems first/); await pg.exec("rollback");
    await pg.exec("update payment_problems set decision='tenant', decided_at=now() where decision is null");
    await pg.exec(mig(`ROLLBACK_${THIS}`));
    assert.equal(await def("public.a2_assess_late_fees_at(date,boolean)"), fees0); assert.equal(await def("modus_alerts.rent_due(uuid)"), text0);
    assert.ok((await pg.query("select count(*)::int n from payment_problems")).rows[0].n > 0); await owner("select * from money_items_to_review()");
    await pg.exec(mig(THIS)); assert.ok((await owner("select * from payment_problem_history()")).length > 0);
  });
});

describe("what people read", () => {
  test("the two lists of our own codes are the same, and none is also the tenant's", () => {
    const sql = [...mig(THIS).match(/p_code in \(([\s\S]*?)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(sql, [...PLATFORM_CODES].sort()); assert.ok(![...PLATFORM_CODES].some((c) => TENANT_CODES.has(c)));
  });
  test("a cause is only named when it is known", () => {
    assert.equal(classifyRefusal({ type: "invalid_request_error", message: "Your account cannot currently make charges." }, 400).cause, "platform");
    assert.equal(classifyRefusal({ type: "card_error", code: "card_declined", decline_code: "insufficient_funds" }, 402).cause, "tenant");
    assert.equal(classifyRefusal({ type: "card_error", code: "never_seen" }, 402).cause, "unknown"); assert.equal(classifyRefusal(undefined, 402).cause, "unknown");
  });
  test("the tenant is never shown Stripe's text, and only told management knows when it does", () => {
    for (const c of ["tenant", "platform", "unknown"]) { const w = tenantWords(c, "x", true); assert.match(w, /nothing was charged/i); assert.match(w, /still due/); }
    assert.doesNotMatch(tenantWords("platform", "x", false), /We've told/); assert.match(tenantWords("platform", "x", true), /not with your bank/);
  });
  test("a payment that failed on our account limit isn't blamed on the tenant's bank", async () => {
    const db = (failure_reason) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { amount_cents: 100, failure_reason, tenants: { name: "Pat", email: "p@test.invalid" } } }) }) }) }) });
    assert.match((await paymentNotice({ action: "failed", paymentIntentId: "pi_1" }, db("charge_exceeds_source_limit"))).text, /our side, not with your bank/);
    assert.match((await paymentNotice({ action: "failed", paymentIntentId: "pi_1" }, db("insufficient_funds"))).text, /Your bank did not complete/);
  });
  test("the owner's lines say what to do, and nothing says it was resolved", () => {
    const r = { item: "problem_platform", unit_number: "4", amount_cents: 130000, reason: "charge_exceeds_source_limit", since: "2027-01-02T15:00Z", problem_id: "p1", attempts: 3 }, d = describeItem(r);
    assert.match(d.title, /Unit 4: our side refused a \$1,300\.00 payment/); assert.match(d.text, /Modus's Stripe limit\), 3 attempts/); assert.match(d.action, /until you decide/); assert.match(itemKey(r), /p1/);
    assert.match(problemNotice({ unit: "4", amountCents: 130000, cause: "unknown", code: "x<b>" }).html, /x&lt;b&gt;/);
  });
  test("the late-fee e-mail says who is waiting for a decision", async () => {
    const sent = [], out = await assessLateFees({ db: { rpc: async () => ({ data: [{ tenant_name: "Pat", outcome: "deferred: a refused payment needs your decision" }] }) }, send: async (m) => { sent.push(m); return { ok: true }; }, to: "o@test.invalid", now: new Date("2027-01-06T15:00Z") });
    assert.equal(out.waiting, 1); assert.match(sent[0].subject, /waiting for your decision/); assert.doesNotMatch(sent[0].text, /still processing/);
  });
  test("a held reminder isn't sent and management gets the name", async () => {
    const chain = (data) => { const q = { select: () => q, eq: () => q, then: (ok) => ok({ data, error: null }) }; return q; }, sent = [];
    const db = { from: (t) => chain(t === "tenants" ? [{ id: "t1", name: "Pat", email: "p@test.invalid", units: { unit_number: "4" } }] : []), rpc: async (f) => ({ data: f === "a2_pay_rent_internal" ? { ledger_active: true, online_available: true, payable_cents: 1000 } : f === "rent_reminder_hold" ? "their online payment was refused" : null, error: null }) };
    const r = await sendRentReminders({ db, send: async (m) => { sent.push(m); return { ok: true }; }, now: new Date("2027-01-05T15:00Z"), waitMs: 1 });
    assert.equal(sent.length, 0); assert.equal(r.held[0].unit, "4"); assert.match(heldReminderEmail(r.held, r.month).text, /Unit 4, Pat: their online payment was refused/);
  });
});
