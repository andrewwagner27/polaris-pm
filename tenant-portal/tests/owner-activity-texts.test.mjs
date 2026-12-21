// Tickets, tenant messages and ticket replies text the owner; a burst is one text; an emergency never loses its URGENT text. Real alert SQL, made-up people.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const uuid = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const owner = uuid(1), phone = "+16145550100";
const mig = (n) => readFileSync(new URL(`../supabase/migrations/${n}.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("tickets, messages and replies text the owner; bursts are one text; emergencies always get through", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  const run = (sql) => db.exec(sql), val = async (sql) => (await db.query(`select ${sql} as v`)).rows[0].v;
  await run(`create role anon; create role authenticated; create role service_role; create schema auth; create schema net;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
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
    insert into tenants(id,user_id,unit_id,phone_e164) values ('${uuid(2)}','${uuid(12)}','${uuid(4)}','+16145550102'),('${uuid(3)}','${uuid(13)}','${uuid(4)}','+16145550103');
    update tenants set sms_consent=false where id='${uuid(3)}'; insert into lease_tenants select '${uuid(6)}',id from tenants;`);
  for (const m of ["20261217000100_notification_outbox", "20261218000200_owner_only", "20261218000300_owner_dispatch", "STAGED_20261218200000_alert_rules", "STAGED_20261219120000_owner_alert_checkbox", "STAGED_20261219200000_owner_activity_texts", "STAGED_20261221121000_cap_ticket_texts"]) await run(mig(m));
  await run(`insert into modus_alerts.config(owner_id,phone,mode,tested_at,consent_at) values ('${owner}','${phone}','live',now(),now()); insert into modus_alerts.owner_dispatch default values;`);
  const ticket = (id, priority = "normal") => run(`insert into maintenance_requests(id,tenant_id,unit_id,priority,status) values ('${uuid(id)}','${uuid(2)}','${uuid(4)}','${priority}','open')`);
  const emergency = (id) => val(`modus_owner_alert('owner_emergency','maintenance_requests:${uuid(id)}','${uuid(2)}')`);
  const texts = async () => (await db.query("select kind from modus_alerts.jobs where tenant_id is null order by created_at, event_key")).rows.map((r) => r.kind);
  const claim = (mode) => val(`modus_claim_alert('${mode}','${owner}','${phone}')`);
  const reset = () => run("delete from modus_alerts.jobs where true");

  for (const mode of ["live", "owner"]) {
    await run(`update modus_alerts.config set mode='${mode}' where true`); const base = mode === "live" ? 100 : 200;
    await ticket(base + 1); assert.deepEqual(await texts(), ["owner_ticket"], mode);
    await run("update modus_alerts.owner_dispatch set nonce=null where true; select modus_alerts.wake_owner()");
    assert.ok(await val("(select nonce from modus_alerts.owner_dispatch)"), mode + ": the sender is woken");
    assert.equal((await claim(mode)).kind, "owner_ticket"); assert.equal((await claim(mode)), null);
    await reset();

    await ticket(base + 2, "urgent"); await emergency(base + 2); assert.deepEqual(await texts(), ["owner_emergency"], "marked urgent: one text");
    await reset();
    await ticket(base + 3); await emergency(base + 3); await emergency(base + 3);
    assert.deepEqual(await texts(), ["owner_emergency"], "emergency wording replaces the waiting ticket text");
    await reset();
    await ticket(base + 4); await claim(mode); await emergency(base + 4); await emergency(base + 4);
    assert.deepEqual((await texts()).sort(), ["owner_emergency", "owner_ticket"], "already sent: URGENT still goes out, once");
    await reset();

    // A flood of tickets from one unit: 3 texts an hour, then quiet. Emergencies still get through; an hour later it texts again.
    for (let i = 20; i < 30; i++) await ticket(base + i);
    assert.deepEqual(await texts(), ["owner_ticket", "owner_ticket", "owner_ticket"], "ten tickets in a burst: three texts");
    assert.equal(await val(`(select count(*)::int from maintenance_requests where id::text >= '${uuid(base + 20)}' and id::text <= '${uuid(base + 29)}')`), 10, "every ticket is still saved");
    await emergency(base + 29); assert.equal((await texts()).filter((k) => k === "owner_emergency").length, 1, "an emergency past the limit still texts");
    await run("update modus_alerts.jobs set created_at=created_at-interval '61 minutes' where true");
    await ticket(base + 30); assert.equal((await texts()).filter((k) => k === "owner_ticket").length, 4, "an hour later a new ticket texts again");
    await reset();

    // Messages: one text per unit in 5 minutes, whoever in the household writes.
    const says = (id, who) => run(`insert into messages(id,sender_id,tenant_id,lease_id) values ('${uuid(id)}','${uuid(who + 10)}','${uuid(who)}','${uuid(6)}')`);
    const urgentMessage = (id) => val(`modus_owner_alert('owner_emergency','emergency:message:${uuid(id)}','${uuid(2)}')`);
    const later = () => run("update modus_alerts.jobs set created_at=created_at-interval '6 minutes' where true");
    await says(base + 10, 2); await says(base + 11, 2); await says(base + 12, 3); assert.deepEqual(await texts(), ["owner_message"], "a burst is one text");
    assert.equal((await claim(mode)).phone, phone); await later(); await says(base + 13, 2); assert.equal((await texts()).length, 2, "a later message texts again");
    await reset();
    await says(base + 14, 2); await urgentMessage(base + 14); await urgentMessage(base + 14); assert.deepEqual(await texts(), ["owner_emergency"], "waiting message text becomes URGENT");
    await says(base + 15, 2); await claim(mode); await claim(mode); await urgentMessage(base + 15);
    assert.deepEqual((await texts()).sort(), ["owner_emergency", "owner_emergency", "owner_message"], "already sent: URGENT as well");
    await says(base + 16, 2); await urgentMessage(base + 16); assert.equal((await texts()).filter((k) => k === "owner_emergency").length, 3, "a held-back message still gets its URGENT text");
    await reset();

    // Replies: one text per ticket in 5 minutes; another ticket is separate.
    await ticket(base + 6); await ticket(base + 7); await reset();
    const reply = (id) => run(`insert into maintenance_comments(request_id,author_id,visible_to_tenant) values ('${uuid(id)}','${uuid(12)}',true)`);
    await reply(base + 6); await reply(base + 6); await reply(base + 7); assert.deepEqual(await texts(), ["owner_comment", "owner_comment"]);
    await later(); await reply(base + 6); assert.equal((await texts()).length, 3);
    await reset();

    // The owner's own messages, replies and tickets never text the owner.
    await run(`select set_config('test.uid','${owner}',false); insert into maintenance_comments(request_id,author_id,visible_to_tenant) values ('${uuid(base + 6)}','${owner}',true);
      insert into messages(sender_id,tenant_id,lease_id) values ('${owner}','${uuid(2)}','${uuid(6)}')`);
    await ticket(base + 5); assert.deepEqual(await texts(), [], "own activity");
    await run("select set_config('test.uid','',false)"); await reset();
  }
  await run("update modus_alerts.config set consent_at=null where true"); await ticket(301); assert.deepEqual(await texts(), [], "alerts off");
});
