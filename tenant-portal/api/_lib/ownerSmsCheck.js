import { templates } from "../../supabase/functions/dispatch-alerts/worker.js";

export async function ownerSmsCheck(req,res,owner,db,env,send=fetch){
  res.setHeader("Cache-Control","no-store");
  const blocked=()=>res.status(409).json({state:"unavailable"});
  const to=env.LANDLORD_PHONE?.trim(), from=(env.TWILIO_FROM_NUMBER||env.TWILIO_FROM)?.trim();
  const sid=env.TWILIO_ACCOUNT_SID?.trim(),token=env.TWILIO_AUTH_TOKEN?.trim();
  if(env.VERCEL_ENV!=="production" || !["GET","POST"].includes(req.method) ||
    !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(to) || /55501\d\d$/.test(to) || to===from ||
    !/^\+1\d{10}$/.test(from) || !/^AC[0-9a-f]{32}$/i.test(sid) || !token) return blocked();
  const sending=req.method==="POST";
  if(sending && req.body?.confirm!=="one-owner-test") return blocked();
  const {data:job,error}=await db.rpc("owner_sms_check",{p_owner:owner,p_phone:to,p_send:sending});
  if(error||!job) return blocked();
  const headers={Authorization:"Basic "+btoa(sid+":"+token)};
  const url="https://api.twilio.com/2010-04-01/Accounts/"+sid+"/Messages";
  const request=(path,opts)=>send(url+path,{headers,redirect:"error",signal:AbortSignal.timeout(8000),...opts});
  const reply=(state,code)=>res.json({state,code,last4:to.slice(-4),sender:from.slice(-4)});
  if(!sending){
    if(!/^SM[0-9a-f]{32}$/i.test(job.sid)) return reply(job.state||"ready");
    try{
      const receipt=await (await request("/"+job.sid+".json",{})).json();
      if(receipt.sid===job.sid && receipt.to===to && receipt.from===from) return reply(receipt.status,receipt.error_code);
    }catch{ /* Keep recorded state if Twilio is unavailable. */ }
    return reply(job.state);
  }
  if(!job.id||job.state!=="claimed"||job.sid) return blocked();
  let state="unknown",messageSid=null,code;
  try{
    const response=await request(".json",{method:"POST",body:new URLSearchParams({To:to,From:from,Body:templates.test})});
    const result=await response.json();
    if(response.ok && /^SM[0-9a-f]{32}$/i.test(result.sid)){
      messageSid=result.sid;
      state="queued";
    }else if(response.status>=400 && response.status<500){state="failed";code=result.code;}
  }catch{ /* Never retry an ambiguous charge. */ }
  const saved=await db.rpc("modus_finish_alert",{p_id:job.id,p_sid:messageSid,p_state:state});
  return reply(saved.error?"unknown":state,code);
}
