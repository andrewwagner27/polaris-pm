// Fixes made before the January 2027 launch: the six console errors, rent that becomes unpaid after the month's late-fee
// check, texts that never went out, returned payments, and the assistant's reply limit. Made-up data; nothing leaves this computer.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { morningChecks } from "../api/_lib/morningChecks.js";
import { overReplyLimit, limitReached, LIMIT_NOTICE, REPLIES_PER_HOUR, REPLIES_PER_DAY } from "../api/_lib/aiLimit.js";
import { AI_ASSISTANT_NAME } from "../api/_lib/aiSafety.js";
import { vendorPreview, vendorVerifyPin } from "../src/vendorApi.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

describe("morning checks", () => {
  // rpc answers by name; from() answers by table, ignoring filters except eq/in on returned rows.
  const db = ({ rpc = {}, tables = {} }) => ({
    rpc: async (n) => rpc[n] instanceof Error ? { data: null, error: { message: rpc[n].message } } : { data: rpc[n] || [], error: null },
    from: (t) => { let rows = tables[t] || []; const q = { select: () => q, gte: () => q, eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return q; }, in: (k, v) => { rows = rows.filter((r) => v.includes(r[k])); return q; }, then: (ok, no) => Promise.resolve({ data: rows, error: null }).then(ok, no) }; return q; },
  });
  const row = (x) => ({ item: "returned", unit_number: "4", payment_id: "p1", amount_cents: 150000, owner_share_cents: 142500, fee_cents: 7500, since: "2027-01-08T15:00:00Z", reason: "insufficient_funds", ...x });

  test("nothing to report gives no lines", async () => assert.deepEqual(await morningChecks({ db: db({}) }), []));
  test("every kind of item names the unit, the amounts and one next step", async () => {
    const kinds = ["owner_share", "returned", "disputed", "failed", "slow", "split", "no_transfer", "return_rejected", "late_fee", "return_undone", "amount_differs"];
    const l = await morningChecks({ db: db({ rpc: { money_items_to_review: kinds.map((item) => row({ item })) } }) });
    assert.equal(l.length, kinds.length);
    for (const x of l) { assert.match(x, /^Unit 4: /); assert.match(x, /\$1,(500|425)\.00/); assert.match(x, / What to do: [A-Z]/); }
    assert.match(l[0], /owner still holds \$1,425\.00.*\$1,500\.00 on January 8 \(not enough money in the account\).*management fee \$75\.00/);
    assert.match(l[4], /Don't ask the tenant to pay again/); assert.match(l[8], /Assess late fees/);
  });
  test("texts that never went out are counted, without names or numbers", async () => {
    const l = await morningChecks({ db: db({ rpc: { texts_not_sent: [{ audience: "owner", n: 1 }, { audience: "tenant", n: "3" }] } }) });
    assert.match(l[0], /^1 text to you in the last day was not/); assert.match(l[1], /^3 texts to tenants in the last day were not/);
  });
  test("a check that can't be read says so and doesn't hide the others", async () => {
    const l = await quiet(() => morningChecks({ db: db({ rpc: { texts_not_sent: new Error("down"), money_items_to_review: [row({})] } }) }));
    assert.equal(l.length, 2); assert.ok(l.some((x) => /Texts: this could not be checked/.test(x)));
  });
  test("the morning job runs them after the late-fee check", () => {
    const s = read("../api/cron.js"); assert.ok(s.indexOf("await morningChecks({") > s.indexOf("await assessLateFees({"));
  });
});

describe("assistant reply limit (F-25)", () => {
  const now = Date.parse("2027-01-10T15:00:00Z");
  const db = (rows, error = null) => ({ from: () => { const q = { select: () => q, eq: () => q, gte: () => q, order: () => q, limit: async () => ({ data: rows, error }) }; return q; } });
  const replies = (n, minutesAgo, body = "ok") => Array.from({ length: n }, () => ({ created_at: new Date(now - minutesAgo * 6e4).toISOString(), body }));
  test("ordinary use is never limited", async () => assert.deepEqual(await overReplyLimit(db(replies(REPLIES_PER_HOUR - 1, 5)), "t", now), { over: false, told: false }));
  test("the hour and day limits", async () => {
    assert.equal((await overReplyLimit(db(replies(REPLIES_PER_HOUR, 5)), "t", now)).over, true);
    assert.equal((await overReplyLimit(db(replies(REPLIES_PER_HOUR, 90)), "t", now)).over, false);
    assert.equal((await overReplyLimit(db(replies(REPLIES_PER_DAY, 90)), "t", now)).over, true);
  });
  test("the notice is written once", async () => assert.equal((await overReplyLimit(db([...replies(1, 1, LIMIT_NOTICE), ...replies(REPLIES_PER_HOUR, 5)]), "t", now)).told, true));
  test("the notice goes to the tenant who wrote, in the same conversation, and to nobody else", async () => {
    const sent = []; const with_ = (rows) => ({ from: (t) => ({ ...db(rows).from(t), insert: async (r) => { sent.push([t, r]); return { error: null }; } }) });
    const who = { tenantId: "t1", userId: "u1", leaseId: "l1", now };
    assert.equal(await limitReached(with_(replies(REPLIES_PER_HOUR, 5)), who), true); assert.equal(sent.length, 1);
    assert.equal(sent[0][0], "messages"); assert.deepEqual([sent[0][1].recipient_id, sent[0][1].tenant_id, sent[0][1].lease_id, sent[0][1].body], ["u1", "t1", "l1", LIMIT_NOTICE]);
    assert.equal(await limitReached(with_([...replies(1, 1, LIMIT_NOTICE), ...replies(REPLIES_PER_HOUR, 5)]), who), true); assert.equal(sent.length, 1);
    assert.equal(await limitReached(with_(replies(2, 5)), who), false); assert.equal(sent.length, 1);
  });
  test("if the count can't be read, the tenant is answered", async () => assert.equal((await quiet(() => overReplyLimit(db(null, { message: "down" }), "t", now))).over, false));
  test("emergencies are checked first, and the notice carries the assistant's name", () => {
    const s = read("../api/classify-and-route.js"), at = s.indexOf("await limitReached(");
    assert.ok(at > 0 && s.lastIndexOf("if (!detectEmergency(message)) {", at) > at - 200); assert.ok(at < s.indexOf("api.openai.com") || !s.includes("api.openai.com"));
    assert.ok(AI_ASSISTANT_NAME); assert.match(LIMIT_NOTICE, /911/);
  });
});

describe("the console errors found before launch", () => {
  const answer = (status, body) => { globalThis.fetch = async () => new Response(body === undefined ? "" : JSON.stringify(body), { status }); };
  const real = globalThis.fetch;
  test("contractor link: only a refusal means expired; a server problem is an error to retry", async () => {
    try {
      for (const s of [400, 404, 410]) { answer(s, { error: "x" }); assert.deepEqual(await vendorPreview("t"), { valid: false }); }
      for (const s of [500, 502, 429]) { answer(s, { error: "x" }); await assert.rejects(vendorPreview("t")); }
      answer(200, { valid: true, title: "Sink" }); assert.equal((await vendorPreview("t")).title, "Sink");
      answer(503); assert.equal((await vendorVerifyPin("t", "1234")).status, 503);
    } finally { globalThis.fetch = real; }
  });
  test("move-in inspection: having none is not a failed request, and a real failure is shown as one", () => {
    const s = read("../src/MoveInInspection.jsx");
    assert.match(s, /\.limit\(1\)\n\s+\.maybeSingle\(\)/); assert.doesNotMatch(s, /\.limit\(1\)\n\s+\.single\(\)/); assert.match(s, /!loadError && !inspection/);
  });
  test("no page asks for a database function or column that doesn't exist", () => {
    const src = new URL("../src/", import.meta.url);
    const all = readdirSync(src, { recursive: true }).filter((f) => /\.jsx?$/.test(f)).map((f) => read(new URL(f.replace(/\\/g, "/"), src))).join("\n");
    assert.doesNotMatch(all, /get_lease_financial_summary/); assert.doesNotMatch(all, /select\("legal_hold"\)/);
  });
  test("conversation export refuses anyone but the owner (F-44)", () => {
    const s = read("../supabase/functions/export-conversation/index.ts");
    assert.ok(s.indexOf("if (!isLandlord(caller))") > 0 && s.indexOf("if (!isLandlord(caller))") < s.indexOf('.from("tenants")'));
  });
});

// The real fee rules and the new list, on a throwaway Postgres.
test("rent that becomes unpaid after the month's late-fee check", async (t) => {
  const pg = new PGlite({ extensions: { pgcrypto } }); t.after(() => pg.close());
  await pg.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window"]) await pg.exec(mig(m));
  const day = (d) => pg.exec(`create or replace function public.a2_today() returns date language sql stable as $$ select date '${d}' $$;`);
  await day("2027-01-06"); await pg.exec(read("./db/fixture.sql"));
  await pg.exec("alter table recurring_charges add column if not exists day_of_month int");
  await pg.exec(mig("STAGED_20261226000000_rent_reliability").match(/create or replace function public\.late_fee_reaches[\s\S]*?\n\$\$;/)[0]);
  await assert.rejects(pg.exec(mig("STAGED_20261228000000_morning_checks")), /rent_reliability first/, "refuses to run out of order"); await pg.exec("rollback");
  // Only what the list needs from the two releases it builds on.
  await pg.exec(`create function public.unsettled_rent_cents(uuid,uuid,date) returns bigint language sql stable as $$ select 0::bigint $$;
    create schema if not exists modus_alerts; create table if not exists modus_alerts.jobs(kind text, state text, created_at timestamptz default now());`);
  for (let i = 0; i < 2; i++) await pg.exec(mig("STAGED_20261228000000_morning_checks"));
  await pg.exec(`delete from payment_application_pins; alter table tenant_charges disable trigger all; delete from tenant_charges; alter table tenant_charges enable trigger all;
    update recurring_charges set start_date='2027-01-01', end_date=null; begin; set local role service_role; select * from a2_generate_charges('2027-01-01'); commit;`);
  const service = async (sql) => { await pg.exec("begin; set local role service_role"); try { return (await pg.query(sql)).rows; } finally { await pg.exec("commit"); } };
  const list = () => service("select * from rent_without_late_fee()");

  assert.deepEqual(await list(), [], "before the month's check there is nothing to report");
  const run = await service("select * from a2_assess_late_fees()"); assert.ok(run.some((r) => r.outcome === "late fee charged"));
  assert.deepEqual(await list(), [], "charged rent is already decided");
  // Take one home's fee and audit away: the state left when a cleared payment bounces after the check.
  const { rent_charge_id: cid } = run.find((r) => r.outcome === "late fee charged");
  await pg.exec(`alter table tenant_charges disable trigger all; delete from tenant_charges where source='late_fee' and rent_charge_id='${cid}'; alter table tenant_charges enable trigger all;
    alter table a2_late_fee_audit disable trigger all; delete from a2_late_fee_audit where rent_charge_id='${cid}'; alter table a2_late_fee_audit enable trigger all;`);
  await day("2027-01-09");
  assert.deepEqual((await service("select * from a2_assess_late_fees()")).filter((r) => r.rent_charge_id === cid), [], "the daily check does not look at it again this month");
  const told = await list(); assert.equal(told.length, 1); assert.ok(Number(told[0].open_cents) > 0);
  assert.equal(await pg.query("select count(*)::int n from tenant_charges where source='late_fee'").then((r) => r.rows[0].n), run.filter((r) => r.outcome === "late fee charged").length - 1, "listing charges nobody");
  await pg.exec("begin; set local role anon"); await assert.rejects(pg.query("select * from rent_without_late_fee()"), /permission denied/); await pg.exec("rollback");

  await pg.exec("insert into modus_alerts.jobs(kind,state) values ('owner_message','skipped'),('message','sent'),('rent','failed'),('test','skipped')");
  assert.deepEqual((await service("select * from texts_not_sent(now() - interval '1 day')")).map((r) => [r.audience, Number(r.n)]), [["owner", 1], ["tenant", 1]]);
  await pg.exec(mig("ROLLBACK_STAGED_20261228000000_morning_checks"));
  assert.equal((await pg.query("select to_regprocedure('public.rent_without_late_fee(date)') f")).rows[0].f, null);
});
