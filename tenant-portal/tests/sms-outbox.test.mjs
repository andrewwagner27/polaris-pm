import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { dispatch, templates } from "../supabase/functions/dispatch-alerts/worker.js";

const uuid = n => "00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const owner=uuid(1), phone="+16145550100", resident="+16145550102";
const env={MODUS_ALERT_MODE:"pilot",TWILIO_ENABLED:"true",ALERT_CRON_SECRET:"a".repeat(40),
  MODUS_OWNER_ID:owner,LANDLORD_PHONE:phone,TWILIO_FROM_NUMBER:"+16145550110",
  TWILIO_ACCOUNT_SID:"AC"+"a".repeat(32),TWILIO_AUTH_TOKEN:"fixture",SUPABASE_URL:"https://example.invalid"};
const req = () => new Request("https://example.invalid",{method:"POST",headers:{Authorization:"Bearer "+env.ALERT_CRON_SECRET}});
test("fixed, single segment alerts; off and pilot reject tenant deliveries",async()=>{
  for(const body of Object.values(templates)){
    assert.ok(body.length<=160 && /^[A-Za-z0-9 .:'\/]+$/.test(body),body);
    assert.match(body,/STOP/);
  }
  let sends=0;
  const deps={env,rpc:async()=>({id:"x",phone:resident,kind:"rent"}),send:()=>{sends++}};
  assert.equal((await dispatch(new Request("https://example.invalid"),deps)).status,403);
  assert.equal((await dispatch(req(),deps)).status,503);
  for(const mode of ["live","off",undefined]){
    assert.equal((await (await dispatch(req(),{...deps,env:{...env,MODUS_ALERT_MODE:mode}})).json()).disabled,true);
  }
  assert.equal(sends,0);
});

test("PostgreSQL triggers through the real dispatch worker with synthetic phones and receipts",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const run=sql=>db.exec(sql);
  const val=async sql=> (await db.query("select "+sql+" as v")).rows[0].v;
  await run(`
    create role anon; create role authenticated; create role service_role; create schema auth;
    create function auth.uid() returns uuid language sql as $$select '${owner}'::uuid$$;
    create table tenants(id uuid primary key,user_id uuid,unit_id uuid,status text default 'active', archived bool default false,
      phone_e164 text,sms_consent_at timestamptz default now(),sms_consent bool default true);
    create table units(id uuid,property_id uuid);
    create table properties(id uuid,owner_email text);
    create table leases(id uuid,unit_id uuid,start_date date,end_date date);
    create table lease_tenants(lease_id uuid,tenant_id uuid);
    create table messages(id uuid default gen_random_uuid(),sender_id uuid,tenant_id uuid,lease_id uuid,agent_name text,source text default 'in_app',sms_request_key text);
    create table maintenance_requests(id uuid,unit_id uuid,tenant_id uuid,status text,scheduled_date date,scheduled_time text);
    create table maintenance_comments(id uuid default gen_random_uuid(),request_id uuid,author_id uuid,visible_to_tenant boolean,author_type text);
    create table sms_opt_outs(phone_e164 text, opted_in_at timestamptz);
    create table sms_consent_events(terms_version text);
    create table sms_delivery_log(message_sid text,status text);
    create function a2_today() returns date language sql as $$select current_date$$;
    create function lease_current_for_tenant(uuid) returns uuid language sql as $$select lease_id from public.lease_tenants where tenant_id=$1$$;
    create function resolve_owner_id_by_email(text) returns uuid language sql as $$select $1::uuid$$;
    create function is_manager_for_tenant(uuid,uuid) returns boolean language sql as $$select false$$;
    create function sms_is_opted_out(text) returns boolean language sql as $$select exists(select from public.sms_opt_outs where phone_e164=$1 and opted_in_at is null)$$;
    create function sms_destination(uuid) returns text language sql as $$select phone_e164 from public.tenants where id=$1 and sms_consent and not archived and not public.sms_is_opted_out(phone_e164)$$;
    create table ledger(d jsonb);
    create function a2_pay_rent_internal(uuid) returns jsonb language sql as $$select d from public.ledger$$;
    insert into properties values ('${uuid(5)}','${owner}');
    insert into units values ('${uuid(4)}','${uuid(5)}');
    insert into leases values ('${uuid(6)}','${uuid(4)}',current_date-5,null);
    insert into tenants(id,user_id,unit_id,phone_e164) values
      ('${uuid(2)}','${uuid(12)}','${uuid(4)}','${resident}'),('${uuid(3)}','${uuid(13)}','${uuid(4)}','+16145550103');
    insert into lease_tenants select '${uuid(6)}',id from tenants;
  `);
  await run(readFileSync(new URL("../supabase/migrations/20261217000100_notification_outbox.sql",import.meta.url),"utf8"));
  const msg=(sender=owner,shared=true)=>run(`insert into messages(sender_id,tenant_id,lease_id) values ('${sender}','${uuid(2)}',${shared?"'"+uuid(6)+"'":"null"})`);
  const count=cond=>val("(select count(*)::int from modus_alerts.jobs where "+cond+")");
  const pending=()=>count("state='pending'");
  const rpc=async(name,args)=>(await db.query("select public."+name+"("+Object.keys(args).map((_,i)=>"$"+(i+1)).join(",")+") as result",Object.values(args))).rows[0].result;
  const sent=[];
  const worker=async(mode="pilot",timeout=false)=>dispatch(req(),{env:{...env,MODUS_ALERT_MODE:mode,TENANT_SMS_ENABLED:String(mode==="live")},rpc,
    send:async(_,opts)=>{
      sent.push(Object.fromEntries(opts.body));
      if(timeout) throw Error("timeout");
      const sid="SM"+String(sent.length).padStart(32,"0");
      await run("insert into sms_delivery_log values ('"+sid+"','delivered')");
      return Response.json({sid});
    }});
  await msg();
  assert.equal(await pending(),0);
  await run(`insert into modus_alerts.config(owner_id,phone,mode) values ('${owner}','${phone}','pilot')`);
  await assert.rejects(run("update modus_alerts.config set mode='live'"));
  await assert.rejects(val("modus_alert_preferences('test')"));
  await val("modus_alert_preferences('enable')");
  await val("modus_alert_preferences('test')");
  await assert.rejects(val("modus_alert_preferences('test')"));
  await msg();
  assert.equal(await pending(),1);
  assert.equal((await worker()).status,200);
  assert.deepEqual(sent.map(s=>s.To),[phone]);
  assert.equal(await count("state='delivered'"),1);
  await run("insert into sms_delivery_log values ('SM00000000000000000000000000000001','sent')");
  assert.equal(await count("state='delivered'"),1);
  await run(readFileSync(new URL("../supabase/migrations/20261218000200_owner_only.sql",import.meta.url),"utf8"));
  await run("begin; update modus_alerts.config set mode='owner'");
  await msg(); await msg(uuid(12));
  await run(`insert into maintenance_requests(id,tenant_id,unit_id) values ('${uuid(95)}','${uuid(2)}','${uuid(4)}')`);
  assert.equal(await pending(),2);
  assert.equal(await count("tenant_id is not null"),0);
  await worker("owner");
  assert.deepEqual(sent.slice(1).map(s=>s.To),[phone,phone]);
  await run("rollback");
  sent.length=1;
  await run("update modus_alerts.config set mode='live'");
  await msg(); await msg(); await msg(uuid(12)); await msg(uuid(12),false);
  assert.equal(await pending(),3);
  await run(`update tenants set sms_consent=false where id='${uuid(3)}'`);
  await worker("live");
  assert.deepEqual(sent.slice(1).map(s=>s.To).sort(),[phone,resident]);
  await run(`update tenants set sms_consent=true;
    insert into maintenance_requests values ('${uuid(7)}','${uuid(4)}','${uuid(2)}','open',null,null);
    update maintenance_requests set status='open';
    update maintenance_requests set scheduled_date=current_date;
    insert into maintenance_comments(request_id,author_id,visible_to_tenant) values
      ('${uuid(7)}','${owner}',false),('${uuid(7)}','${uuid(13)}',true),('${uuid(7)}','${owner}',true);`);
  assert.equal(await pending(),6);
  await run(`delete from lease_tenants where tenant_id='${uuid(3)}'`);
  await worker("live");
  assert.equal(sent.length,7);
  await run(`insert into ledger select jsonb_build_object('ledger_active',true,'pending_cents',0,'stale_pending_cents',0,'payable_cents',200,
    'rent_lines',jsonb_build_array(jsonb_build_object('due_date',current_date,'open_cents',200)))`);
  assert.equal(await val("modus_alerts.rent_due('"+uuid(2)+"')"),true);
  await val("modus_alerts.queue_rent_at(9)");
  assert.equal(await pending(),0);
  await val("modus_alerts.queue_rent_at(10)");
  await val("modus_alerts.queue_rent_at(10)");
  assert.equal(await pending(),2);
  await run(`update ledger set d=d||'{"pending_cents":1}'::jsonb`);
  assert.equal(await val("modus_alerts.rent_due('"+uuid(2)+"')"),false);
  await worker("live");
  assert.equal(await count("kind='rent' and state='skipped'"),2);
  assert.equal(sent.length,7);
  await msg(uuid(12));
  await worker("live",true);
  await worker("live");
  assert.equal(await count("state='unknown'"),1);
  assert.equal(sent.length,8);
  await run("update ledger set d=d||'{\"pending_cents\":0,\"payable_cents\":0}'::jsonb");
  assert.equal(await val("modus_alerts.rent_due('"+uuid(2)+"')"),false);
  await run("update ledger set d=d||'{\"payable_cents\":200}'::jsonb");
  await val("modus_alerts.enqueue('rent','new-date','"+uuid(2)+"',null,'"+uuid(4)+"')");
  await worker("live");
  assert.equal(sent.at(-1).Body,templates.rent);
  assert.equal(sent.at(-1).To,resident);
  await run("update properties set owner_email='"+uuid(14)+"'");
  await msg(uuid(12));
  assert.equal(await pending(),0);
  await run("update properties set owner_email='"+owner+"'");
  await run(`insert into sms_opt_outs values ('${phone}',null)`);
  await msg(uuid(12));
  assert.equal(await pending(),0);
  assert.equal(await val("has_function_privilege('authenticated','public.modus_claim_alert(text,uuid,text)','execute')"),false);
});
