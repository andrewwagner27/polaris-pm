import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createHmac } from "node:crypto";
import { handle as send } from "../supabase/functions/send-sms/handler.ts";
import { handle as receive } from "../supabase/functions/twilio-webhook/handler.ts";
import { sendTenantSms } from "../api/_lib/sms.js";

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
  const messages=[], requests=[], logs=[];
  const db = {
    auth:{getUser:async()=>({data:{user:{id:"owner"}}})},
    async rpc(name) {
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
    send:()=>out(new Request(url,{method:"POST",body:JSON.stringify({tenant_id:"tenant",body:"Hello",idempotency_key:"one"})})),
    receive:fields=>{
      const form={AccountSid:"ACtest",MessageSid:"SMreply",From:phone,To:env.TWILIO_FROM_NUMBER, ...fields};
      const signature=createHmac("sha1",env.TWILIO_AUTH_TOKEN).update(url+Object.keys(form).sort().map(k=>k+form[k]).join("")).digest("base64");
      return inbound(new Request("https://internal.invalid/webhook",{method:"POST",body:new URLSearchParams(form),headers:{"x-twilio-signature":signature}}));
    }};
}

test("owner text, signed delivery receipt and resident reply use the right login IDs",async()=>{
  const f=fixture();
  const response=await f.send();
  assert.equal(response.status,200);
  assert.ok(response.headers.has("Access-Control-Allow-Origin"));
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].StatusCallback,url);
  assert.equal(f.requests[0].To,phone);
  assert.equal(f.messages[0].recipient_id,"resident");
  assert.equal(f.messages[0].sms_message_sid,"SMtest");
  assert.equal(f.messages[0].sms_request_key,"one");
  assert.equal(f.messages[0].sms_delivery_status,"queued");
  assert.equal((await f.receive({MessageSid:"SMtest",From:env.TWILIO_FROM_NUMBER,To:phone,MessageStatus:"delivered"})).status,200);
  assert.equal(f.messages[0].sms_delivery_status,"delivered");
  assert.equal(f.logs.length,1);
  assert.equal((await f.receive({Body:"Thanks",MessageStatus:"received"})).status,200);
  assert.equal(f.messages[1].sender_id,"resident");
  assert.equal(f.messages[1].tenant_id,"tenant");
  assert.equal(f.messages[1].recipient_id,"owner");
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

test("automated alerts cannot bypass consent or choose a different number",async()=>{
  const sent=[];
  const opts={tenantId:"tenant",env,body:"Test",to:"+16145550333",fetchImpl:async(_,req)=>{
    sent.push(req.body.get("To"));return Response.json({sid:"SMmock"});
  }};
  for(const result of [{data:null},{error:true,data:phone}]){
    await sendTenantSms({...opts,db:{rpc:async()=>result}});
  }
  await sendTenantSms({...opts,env:{...env,TENANT_SMS_PILOT_PHONE:""},db:{rpc:async()=>({data:phone})}});
  assert.equal(sent.length,0);
  await sendTenantSms({...opts,db:{rpc:async name=>{assert.equal(name,"sms_destination");return {data:phone}}}});
  assert.deepEqual(sent,[phone]);
});
