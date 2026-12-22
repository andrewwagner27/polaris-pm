// tests/db/bill-texts.e2e.mjs: insurance and property tax reminders also text the owner (STAGED_20261223020000_bill_texts),
// on a real Postgres with every migration in production order (tests/db/full-chain-up.sh). The real queue SQL decides
// what is sent; the dispatcher's fixed wording is checked too. Nothing is sent anywhere. Made-up owner and phone.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { templates } from "../../supabase/functions/dispatch-alerts/worker.js";

const env = { ...process.env, PGHOST: "localhost", PGPORT: process.env.PGPORT || "55432", PGUSER: "postgres", PGPASSWORD: process.env.PGPASSWORD || "postgres", PGDATABASE: "modus_e2e" };
const psql = (sql) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fails = (fn) => { try { fn(); return null; } catch (e) { return String(e.stderr || e.message); } };
const OWNER = randomUUID(), PHONE = "+16145550199";
const claim = (mode = "owner") => { const r = psql(`select public.modus_claim_alert('${mode}', '${OWNER}', '${PHONE}')`); return r ? JSON.parse(r) : null; };
const queue = (day) => psql(`select public.modus_owner_bill_alert('property-bills/${day}')`);

before(() => {
  assert.equal(psql("select to_regprocedure('public.modus_owner_bill_alert(text)') is not null"), "t", "run tests/db/full-chain-up.sh first");
  // Production calls the sender through pg_net; locally a stand-in records the call (as tests/tenant-notifications does).
  psql(`create schema if not exists net; create table if not exists net.calls (id serial);
        create or replace function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint
          language sql as $$ insert into net.calls default values returning id::bigint $$`);
  psql(`delete from modus_alerts.jobs; delete from modus_alerts.config;
        insert into modus_alerts.config (owner_id, phone, mode, tested_at, consent_at) values ('${OWNER}', '${PHONE}', 'owner', now(), now());
        insert into modus_alerts.owner_dispatch select where not exists (select from modus_alerts.owner_dispatch)`);
});

test("one bill text per day reaches the owner's phone with fixed wording", () => {
  assert.equal(queue("2027-01-09"), "t");
  assert.equal(queue("2027-01-09"), "f", "the same day is queued once");
  const job = claim();
  assert.equal(job.kind, "owner_bill"); assert.equal(job.phone, PHONE);
  assert.equal(claim(), null, "nothing else waiting");
  assert.match(templates.owner_bill, /^Modus: An insurance or property tax payment is coming due or overdue\. .* STOP to opt out\.$/);
  assert.doesNotMatch(templates.owner_bill, /\$|\d{4}/, "no amounts or dates in the text");
});

test("the sender is woken for it in owner-only mode", () => {
  psql("update modus_alerts.owner_dispatch set nonce = null");
  queue("2027-01-10");
  psql("select modus_alerts.wake_owner()");
  assert.equal(psql("select nonce is not null from modus_alerts.owner_dispatch limit 1"), "t");
  assert.equal(claim().kind, "owner_bill");
});

test("no text when owner texts are off, the owner hasn't agreed, or the number opted out", () => {
  psql("update modus_alerts.config set mode = 'off'");
  assert.equal(queue("2027-01-11"), "f");
  psql("update modus_alerts.config set mode = 'owner', consent_at = null");
  assert.equal(queue("2027-01-12"), "f");
  psql("update modus_alerts.config set consent_at = now()");
  queue("2027-01-13");
  psql(`insert into sms_opt_outs (phone_e164) values ('${PHONE}')`);
  assert.equal(claim(), null, "an opted-out number is skipped");
  assert.equal(psql("select state from modus_alerts.jobs where event_key = 'property-bills/2027-01-13'"), "skipped");
  psql(`delete from sms_opt_outs where phone_e164 = '${PHONE}'`);
});

test("only the server can queue it, and only with a bill event", () => {
  assert.match(fails(() => psql(`begin; set local role authenticated; select public.modus_owner_bill_alert('property-bills/2027-01-14'); commit;`)), /permission denied/);
  assert.match(fails(() => psql("select public.modus_owner_bill_alert('anything')")), /Invalid alert/);
});

test("reminders can be recorded at 15 days", () => {
  const prop = psql("select id from properties order by id limit 1");
  const bill = psql(`insert into property_bills (property_id, kind, name, next_due) values ('${prop}', 'property_tax', 'Fifteen day check', '2027-02-08') returning id`).split("\n")[0];
  psql(`insert into property_bill_reminders (bill_id, due_date, stage) values ('${bill}', '2027-02-08', 'due_15'), ('${bill}', '2027-02-08', 'coverage_15')`);
  assert.match(fails(() => psql(`insert into property_bill_reminders (bill_id, due_date, stage) values ('${bill}', '2027-02-08', 'due_99')`)), /check constraint/);
});
