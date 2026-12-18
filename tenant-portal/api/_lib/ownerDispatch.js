import { dispatch } from "../../supabase/functions/dispatch-alerts/worker.js";

export async function ownerDispatch(req,res,db,env){
  const token=req.headers.authorization?.match(/^Bearer ([a-f0-9-]{36})$/i)?.[1];
  if(!token || req.method!=="POST" || env.VERCEL_ENV!=="production") return res.status(403).end();
  async function rpc(name,args){
    const {data,error}=await db.rpc(name,args);
    if(error) throw Error("Owner notification operation failed");
    return data;
  }
  const binding=await rpc("owner_dispatch_start",{token});
  if(!binding?.owner) return res.status(403).end();
  const mobile=env.LANDLORD_PHONE?.trim(), sender=env.TWILIO_FROM_NUMBER?.trim();
  if(binding.test){
    const sid=env.TWILIO_ACCOUNT_SID.trim();
    if(!/^SM[0-9a-f]{32}$/i.test(binding.test))return res.status(409).end();
    const receipt=await fetch("https://api.twilio.com/2010-04-01/Accounts/"+sid+"/Messages/"+binding.test+".json",{
      headers:{Authorization:"Basic "+btoa(sid+":"+env.TWILIO_AUTH_TOKEN.trim())},
      redirect:"error",signal:AbortSignal.timeout(8000)
    }).then(r=>r.json());
    if(receipt.sid!==binding.test||receipt.to!==mobile||receipt.from!==sender||receipt.status!=="delivered")
      return res.status(409).end();
    await rpc("bind_owner_alerts",{s:binding.test,mobile});
    return res.json({bound:true});
  }
  // The owner's switch in Settings (modus_tenant_texts) decides: "live" also sends tenant texts, anything else only the owner's.
  const live=binding.mode==="live";
  const response=await dispatch(new Request("https://localhost",{method:"POST",headers:{authorization:"Bearer "+token}}),
    {rpc,env:{...env,LANDLORD_PHONE:mobile,TWILIO_FROM_NUMBER:sender,TWILIO_ACCOUNT_SID:env.TWILIO_ACCOUNT_SID.trim(),
      TWILIO_AUTH_TOKEN:env.TWILIO_AUTH_TOKEN.trim(),MODUS_OWNER_ID:binding.owner,MODUS_ALERT_MODE:live?"live":"owner",
      TWILIO_ENABLED:"true",TENANT_SMS_ENABLED:String(live),ALERT_CRON_SECRET:token}});
  return res.status(response.status).json(await response.json());
}
