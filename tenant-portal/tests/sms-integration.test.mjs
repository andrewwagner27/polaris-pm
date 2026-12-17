import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createHmac } from "node:crypto";
import { handle as send } from "../supabase/functions/send-sms/handler.ts";
import { handle as receive } from "../supabase/functions/twilio-webhook/handler.ts";


const url = "https://example.invalid/functions/v1/twilio-webhook";
const env = {
  SUPABASE_URL: "https://example.invalid", TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "fixture", TWILIO_FROM_NUMBER: "+16145550100",
  LANDLORD_PHONE: "+16145550102", SMS_ENABLED:"true", TWILIO_ENABLED:"true",
  TENANT_SMS_ENABLED:"true", TENANT_SMS_PILOT_PHONE:"+16145550101", VERCEL_ENV:"production",
};
const phone = "+16145550101";
const tenant = {id:"tenant",user_id:"resident",phone_e164:phone,sms_consent:true,
  units:{properties:{owner_email:"owner@example.invalid"}}};

// Exercise both production adapters with network and database boundaries replaced.
function fixture(options={}) {
  const messages=[], requests=[], logs=[], keywords=[];
  const db = {
    auth:{getUser:async()=>({data:{user:{id:"owner"}}})},
    async rpc(name,args) {
      if (["sms_record_opt_out","sms_record_opt_in"].includes(name)) {
        keywords.push([name,args.p_phone]);
        return {error:null};
      }
      const values={resolve_owner_id_by_email:options.owner ?? "owner",sms_destination:phone,
        tenant_by_phone:[{tenant_id:"tenant",landlord_id:"owner"}],sms_is_opted_out:false};
      assert.ok(Object.hasOwn(values,name));
      if(options.lookupFailure && name==="sms_is_opted_out")return {data:null,error:{}};
      return {data:values[name]};
    },
    from(table){
      let result={data:null};
      const query={
        select(_,opts){
          if(table==="profiles")result.data={role:"landlord"};
          if(table==="tenants")result.data=tenant;
          if(table==="lease_tenants")result=opts?.head?{count:options.members??1}:{data:[{lease_id:"lease"}]};
          return query;
        },
        eq(){return query},in(){return query},single(){return query},maybeSingle(){return query},
        insert(row){
          if(table==="messages"){messages.push({...row,id:"msg"+messages.length});result.data=messages.at(-1)}
          else if(table==="sms_delivery_log")logs.push(row);
          return query;
        },
        update(row){Object.assign(messages[0],row);result.data=messages[0];return query},
        then(resolve){resolve(result)},
      };
      return query;
    },
  };
  function load(name,handle){
    const source=stripTypeScriptTypes(readFileSync(new URL("../supabase/functions/"+name+"/index.ts",import.meta.url),"utf8").replace(/^import .+$/gm,""));
    let run;
    new Function("serve","createClient","handle","corsHeaders","Deno","fetch",source)(
      fn=>{run=fn},()=>db,handle,()=>({"Access-Control-Allow-Origin":"https://example.invalid"}),
      {env:{get:key=>options.env?.[key]??env[key]}},async(_,req)=>{
        requests.push(Object.fromEntries(new URLSearchParams(req.body)));
        return Response.json({sid:"SMtest"});
      });
    return run;
  }
  const out=load("send-sms",send), inbound=load("twilio-webhook",receive);
  return {messages,requests,logs,
    keywords,
    send:()=>out(new Request(url,{method:"POST",body:JSON.stringify({tenant_id:"tenant",body:"Hello",idempotency_key:"one"})})),
    receive:fields=>{
      const form={AccountSid:"ACtest",MessageSid:"SMreply",From:phone,To:env.TWILIO_FROM_NUMBER, ...fields};
      const signature=createHmac("sha1",env.TWILIO_AUTH_TOKEN).update(url+Object.keys(form).sort().map(k=>k+form[k]).join("")).digest("base64");
      return inbound(new Request("https://internal.invalid/webhook",{method:"POST",body:new URLSearchParams(form),headers:{"x-twilio-signature":signature}}));
    }};
}

test("one-way notifications keep the message private and ignore ordinary SMS replies",async()=>{
  const f=fixture();
  const response=await f.send();
  assert.equal(response.status,410);
  assert.ok(response.headers.has("Access-Control-Allow-Origin"));
  assert.equal(f.requests.length,0);
  assert.equal(f.messages.length,0);
  f.messages.push({sms_message_sid:"SMtest",sms_delivery_status:"queued"});
  assert.equal((await f.receive({MessageSid:"SMtest",From:env.TWILIO_FROM_NUMBER,To:phone,MessageStatus:"delivered"})).status,200);
  assert.equal(f.messages[0].sms_delivery_status,"delivered");
  assert.equal(f.logs.length,1);
  assert.equal((await f.receive({Body:"Thanks",MessageStatus:"received"})).status,200);
  assert.equal(f.messages.length,1);
  assert.equal((await f.receive({Body:"HELP",OptOutType:"HELP"})).status,200);
  assert.equal(f.messages.length,1);
});

test("signed opt-outs survive notification-only mode without creating conversations or billable replies", async()=>{
  const f=fixture();
  for (const Body of ["Please stop texting me", "STOP", "START","HELP","I have a question about rent"]) {
    const result=await f.receive({Body,MessageStatus:"received"});
    assert.equal(result.status,200);
    assert.doesNotMatch(await result.text(),/<Message/);
  }
  assert.deepEqual(f.keywords,[["sms_record_opt_out",phone],["sms_record_opt_out",phone],["sms_record_opt_in",phone]]);
  assert.deepEqual(f.requests,[]);
  assert.deepEqual(f.messages,[]);
});

test("wrong owner, shared leases, disabled tenant delivery and opt-out lookup errors never send",async()=>{
  for(const options of [{owner:"someone-else"},{members:2},{env:{TENANT_SMS_ENABLED:"false"}},{env:{TENANT_SMS_PILOT_PHONE:""}},{lookupFailure:true}]){
    const f=fixture(options);
    await f.send();
    assert.equal(f.requests.length,0);
  }
});

test("wrong destination or account is rejected even with a valid signature",async()=>{
  const f=fixture();
  for(const fields of [{To:"+16145550120"},{AccountSid:"another"}])
    assert.equal((await f.receive({...fields,Body:"Hello"})).status,403);
  assert.equal(f.messages.length,0);
});

test("legacy tenant SMS never sends even with previous pilot credentials",async()=>{
  const f=fixture({env:{MODUS_ALERT_MODE:"live"}});
  assert.equal((await f.send()).status,410);
  assert.deepEqual(f.requests,[]);
});
