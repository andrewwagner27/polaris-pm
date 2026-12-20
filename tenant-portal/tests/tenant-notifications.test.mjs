// What reaches the owner and tenants by text and e-mail. Real alert SQL in PGlite with made-up people; nothing is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { dispatch, templates } from "../supabase/functions/dispatch-alerts/worker.js";
import { ownerDispatch } from "../api/_lib/ownerDispatch.js";
import { paymentEmail, paymentNotice } from "../supabase/functions/_shared/payment-emails.js";
import { sendRentDueSoon, dueSoonDate } from "../api/_lib/rentDueSoon.js";
import { payoutSummary } from "../src/lib/payoutSummary.js";

const uuid = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const owner = uuid(1), phone = "+16145550100", resident = "+16145550102";
const mig = (n) => readFileSync(new URL(`../supabase/migrations/${n}.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("owner texts are limited to urgent things; tenant texts follow the owner's switch", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  const run = (sql) => db.exec(sql), val = async (sql) => (await db.query(`select ${sql} as v`)).rows[0].v;
  await run(`create role anon; create role authenticated; create role service_role; create schema auth; create schema net;
    create function auth.uid() returns uuid language sql as $$select '${owner}'::uuid$$;
    create table net.calls(id serial); create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into net.calls default values returning id::bigint$$;
    create table landlords(auth_user_id uuid,is_active bool); insert into landlords values ('${owner}',true);
    create table tenants(id uuid primary key,user_id uuid,unit_id uuid,status text default 'active',archived bool default false,phone text,phone_e164 text,sms_consent_at timestamptz default now(),sms_consent bool default true);
    create table units(id uuid,property_id uuid); create table properties(id uuid,owner_email text);
    create table leases(id uuid,unit_id uuid,start_date date,end_date date); create table lease_tenants(lease_id uuid,tenant_id uuid);
    create table messages(id uuid default gen_random_uuid(),sender_id uuid,tenant_id uuid,lease_id uuid,agent_name text,source text default 'in_app',sms_request_key text);
    create table maintenance_requests(id uuid default gen_random_uuid(),unit_id uuid,tenant_id uuid,status text,priority text,scheduled_date date,scheduled_time text);
    create table maintenance_comments(id uuid default gen_random_uuid(),request_id uuid,author_id uuid,visible_to_tenant boolean,author_type text);
    create table sms_opt_outs(phone_e164 text,opted_in_at timestamptz); create table sms_consent_events(terms_version text); create table sms_delivery_log(message_sid text,status text);
    create function a2_today() returns date language sql as $$select current_date$$;
    create function lease_current_for_tenant(uuid) returns uuid language sql as $$select lease_id from public.lease_tenants where tenant_id=$1 limit 1$$;
    create function resolve_owner_id_by_email(text) returns uuid language sql as $$select $1::uuid$$;
    create function is_manager_for_tenant(uuid,uuid) returns boolean language sql as $$select false$$;
    create function sms_us_phone(text) returns text language sql as $$select $1$$;
    create function sms_is_opted_out(text) returns boolean language sql as $$select exists(select from public.sms_opt_outs where phone_e164=$1 and opted_in_at is null)$$;
    create function sms_destination(uuid) returns text language sql as $$select phone_e164 from public.tenants where id=$1 and sms_consent and not archived$$;
    create table ledger(d jsonb); create function a2_pay_rent_internal(uuid) returns jsonb language sql as $$select d from public.ledger$$;
    insert into properties values ('${uuid(5)}','${owner}'); insert into units values ('${uuid(4)}','${uuid(5)}'); insert into leases values ('${uuid(6)}','${uuid(4)}',current_date-5,null);
    insert into tenants(id,user_id,unit_id,phone_e164) values ('${uuid(2)}','${uuid(12)}','${uuid(4)}','${resident}'),('${uuid(3)}','${uuid(13)}','${uuid(4)}','+16145550103');
    update tenants set sms_consent=false where id='${uuid(3)}'; insert into lease_tenants select '${uuid(6)}',id from tenants;`);
  for (const m of ["20261217000100_notification_outbox", "20261218000200_owner_only", "20261218000300_owner_dispatch", "STAGED_20261218200000_alert_rules", "STAGED_20261219120000_owner_alert_checkbox"]) await run(mig(m));
  await run(`insert into modus_alerts.config(owner_id,phone,mode,tested_at,consent_at) values ('${owner}','${phone}','owner',now(),now()); insert into modus_alerts.owner_dispatch default values;`);

  let sids = 0; const sent = [], kinds = async () => (await db.query("select kind from modus_alerts.jobs where state='pending' order by kind")).rows.map((r) => r.kind);
  const rpc = async (name, args) => (await db.query(`select public.${name}(${Object.keys(args).map((_, i) => "$" + (i + 1)).join(",")}) as r`, Object.values(args))).rows[0].r;
  // The real production route: one-time token, mode from the database, real worker, fake Twilio.
  const cycle = async () => {
    await run("select modus_alerts.wake_owner()"); const token = await val("(select nonce from modus_alerts.owner_dispatch)");
    if (!token) return "asleep";
    const real = globalThis.fetch; let status = 0;
    globalThis.fetch = async (_u, o) => { sent.push(Object.fromEntries(o.body)); return Response.json({ sid: "SM" + String(++sids).padStart(32, "0") }); };
    const res = { status: (s) => { status = s; return res; }, json: () => res, end: () => res };
    try {
      await ownerDispatch({ method: "POST", headers: { authorization: "Bearer " + token } }, res, { rpc: async (n, a) => ({ data: await rpc(n, a) }) },
        { VERCEL_ENV: "production", LANDLORD_PHONE: phone, TWILIO_FROM_NUMBER: "+16145550110", TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32), TWILIO_AUTH_TOKEN: "x", SUPABASE_URL: "https://example.invalid" });
    } finally { globalThis.fetch = real; }
    return status;
  };
  const tenantSays = () => run(`insert into messages(sender_id,tenant_id,lease_id) values ('${uuid(12)}','${uuid(2)}','${uuid(6)}')`);
  const managementSays = () => run(`insert into messages(sender_id,tenant_id,lease_id) values ('${owner}','${uuid(2)}','${uuid(6)}')`);
  const ticket = (id, priority) => run(`insert into maintenance_requests(id,tenant_id,unit_id,priority,status) values ('${uuid(id)}','${uuid(2)}','${uuid(4)}','${priority}','open')`);

  await tenantSays(); await managementSays(); await ticket(90, "normal");
  await run(`insert into maintenance_comments(request_id,author_id,visible_to_tenant) values ('${uuid(90)}','${uuid(12)}',true)`);
  assert.deepEqual(await kinds(), [], "ordinary activity texts nobody"); assert.equal(await cycle(), "asleep");

  await ticket(91, "urgent"); await val(`modus_owner_alert('owner_emergency','maintenance_requests:${uuid(91)}','${uuid(2)}')`);
  assert.deepEqual(await kinds(), ["owner_emergency"], "one urgent ticket is one text");
  await val(`modus_owner_alert('owner_unpaid','unpaid-rent:01/2027','${uuid(2)}')`); await val(`modus_owner_alert('owner_unpaid','unpaid-rent:01/2027','${uuid(2)}')`);
  await assert.rejects(val(`modus_owner_alert('message','x','${uuid(2)}')`));
  assert.equal(await cycle(), 200);
  assert.deepEqual(sent.map((s) => [s.To, s.Body]), [[phone, templates.owner_emergency], [phone, templates.owner_unpaid]]);

  sent.length = 0;
  assert.equal((await val("modus_tenant_texts(true)")).mode, "live");
  await managementSays(); await tenantSays(); await ticket(92, "normal"); await run(`update maintenance_requests set scheduled_date=current_date+1 where id='${uuid(92)}'`);
  assert.deepEqual(await kinds(), ["maintenance", "message"]); await cycle();
  assert.deepEqual(sent.map((s) => s.To), [resident, resident], "only the tenant who agreed is texted");

  for (const [days, expected] of [[0, true], [3, true], [1, false], [10, false]]) {
    await run(`delete from ledger; insert into ledger select jsonb_build_object('ledger_active',true,'pending_cents',0,'stale_pending_cents',0,'payable_cents',200,'rent_lines',jsonb_build_array(jsonb_build_object('due_date',current_date+${days},'open_cents',200)))`);
    assert.equal(await val(`modus_alerts.rent_due('${uuid(2)}')`), expected, `${days} days before`);
  }
  assert.equal((await val("modus_tenant_texts(false)")).mode, "owner"); sent.length = 0; await managementSays(); assert.deepEqual(await kinds(), []);

  // The owner's own checkbox. Production refuses an UPDATE or DELETE without WHERE from the app, and PGlite does not, so check the text too.
  assert.equal((await val("modus_alert_preferences('disable')")).enabled, false);
  assert.equal((await val("modus_alert_preferences('read')")).enabled, false);
  await run(`insert into sms_opt_outs values ('${phone}',null)`); await assert.rejects(val("modus_alert_preferences('enable')"), /blocked/);
  await run("update sms_opt_outs set opted_in_at=now()"); assert.equal((await val("modus_alert_preferences('enable')")).enabled, true);
  const callable = (await db.query("select proname, prosrc from pg_proc where pronamespace='public'::regnamespace and proname like '%modus_%'")).rows;
  assert.ok(callable.some((f) => f.proname === "modus_alert_preferences"));
  for (const f of callable) for (const s of f.prosrc.replace(/--.*/g, "").split(";")) if (/\bupdate\s+[\w.]+(\s+\w+)?\s+set\b|\bdelete\s+from\b/i.test(s)) assert.match(s, /\bwhere\b/i, f.proname);

  await run("update modus_alerts.config set tested_at=null where false; delete from modus_alerts.config"); await assert.rejects(val("modus_tenant_texts(true)"), /Not available/);
  for (const f of ["modus_owner_alert(text,text,uuid)", "owner_dispatch_start(uuid)"]) assert.equal(await val(`has_function_privilege('authenticated','public.${f}','execute')`), false);
  assert.equal(await val("has_function_privilege('anon','public.modus_tenant_texts(boolean)','execute')"), false);
});

test("text templates stay fixed, short and stoppable; worker refuses tenant texts in owner mode", async () => {
  for (const b of Object.values(templates)) { assert.ok(b.length <= 160 && /^[A-Za-z0-9 .:'/]+$/.test(b), b); assert.match(b, /STOP/); }
  let sends = 0; const env = { MODUS_ALERT_MODE: "owner", TWILIO_ENABLED: "true", ALERT_CRON_SECRET: "a".repeat(40), MODUS_OWNER_ID: owner, LANDLORD_PHONE: phone, TWILIO_FROM_NUMBER: "+16145550110", TWILIO_ACCOUNT_SID: "AC" + "a".repeat(32), TWILIO_AUTH_TOKEN: "x", SUPABASE_URL: "https://example.invalid" };
  const r = await dispatch(new Request("https://example.invalid", { method: "POST", headers: { Authorization: "Bearer " + env.ALERT_CRON_SECRET } }), { env, rpc: async () => ({ id: "x", phone, kind: "message" }), send: () => { sends++; } });
  assert.equal(r.status, 503); assert.equal(sends, 0);
});

test("payment e-mails: receipt and failure, escaped, and only for a changed payment", async () => {
  const failed = paymentEmail("failed", { name: "<b>Ann</b> Lee", amountCents: 125000 });
  assert.match(failed.subject, /\$1,250\.00 did not go through/); assert.match(failed.html, /still due/); assert.doesNotMatch(failed.html, /<b>Ann/);
  assert.match(paymentEmail("paid", { name: "Ann", amountCents: 125050 }).text, /\$1,250\.50 has been received/);
  const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { amount_cents: 100, tenants: { name: "Ann", email: "a@example.test" } } }) }) }) }) };
  const n = await paymentNotice({ action: "failed", paymentIntentId: "pi_1" }, db); assert.equal(n.to, "a@example.test"); assert.equal(n.idempotencyKey, "payment-failed/pi_1");
  for (const action of ["already paid", "ignored", "refunds recorded"]) assert.equal(await paymentNotice({ action, paymentIntentId: "pi_1" }, db), null);
  const api = readFileSync(new URL("../api/stripe-webhook.js", import.meta.url), "utf8"); assert.match(api, /paymentNotice\(result, supabase\)/);
});

test("rent reminder e-mail: 3 days before, only to tenants who still owe that rent", async () => {
  const now = new Date("2026-12-29T12:00:00Z"); assert.equal(dueSoonDate(now), "2027-01-01");
  const line = [{ due_date: "2027-01-01" }], base = { ledger_active: true, online_available: true, payable_cents: 125000, pending_cents: 0, rent_lines: line };
  const dues = { owes: base, paid: { ...base, payable_cents: 0, rent_lines: [] }, processing: { ...base, pending_cents: 5 }, offline: { ...base, online_available: false }, later: { ...base, rent_lines: [{ due_date: "2027-01-05" }] } };
  const q = { select: () => q, eq: () => q, not: () => q, then: (r) => r({ data: Object.keys(dues).map((id) => ({ id, name: id, email: `${id}@example.test` })) }) }, mails = [];
  const out = await sendRentDueSoon({ now, db: { from: () => q, rpc: async (_f, a) => ({ data: dues[a.p_tenant] }) }, send: async (m) => { mails.push(m); return { ok: true }; } });
  assert.deepEqual([out.sent, out.skipped, out.errors], [1, 4, 0]); assert.equal(mails[0].to, "owes@example.test");
  assert.equal(mails[0].subject, "Rent of $1,250.00 is due Friday, January 1"); assert.equal(mails[0].idempotencyKey, "rent-due-soon/2027-01-01/owes");
});

test("payout status explains the usual reasons money hasn't arrived", () => {
  const ok = { bank: { last4: "1234" }, needs: [], payouts_enabled: true, schedule: "daily", available_cents: 0, pending_cents: 0, payouts: [] };
  for (const [change, re, good] of [[{ bank: null }, /no bank.*different account/, false], [{ needs: ["individual.id_number"] }, /needs more information/, false], [{ payouts_enabled: false }, /paused/, false],
    [{ payouts: [{ status: "failed", failure: "Account closed" }] }, /failed: Account closed/, false], [{ schedule: "manual", available_cents: 5 }, /manual/, false],
    [{ payouts: [{ status: "in_transit", amount_cents: 142500, arrival: 1797811200 }] }, /\$1,425\.00 is on its way/, true], [{ pending_cents: 5 }, /still clearing/, true], [{ available_cents: 5 }, /next scheduled/, true], [{}, /Nothing is waiting/, true]]) {
    const s = payoutSummary({ ...ok, ...change }); assert.match(s.message, re); assert.equal(s.ok, good);
  }
});
