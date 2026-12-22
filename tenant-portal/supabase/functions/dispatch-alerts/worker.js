// Only these fixed strings may reach the provider. Never interpolate event data.
export const templates = Object.freeze({
  test: "Modus: Test notification only. No tenant was contacted. Open https://www.getmodusam.com for support. HELP for help. STOP to opt out.",
  message: "Modus: New message. Sign in at https://www.getmodusam.com and open Messages to read or reply. Text replies aren't monitored. STOP to opt out.",
  maintenance: "Modus: Your maintenance ticket was updated. Sign in at https://www.getmodusam.com for details. Use Messages for help. STOP to opt out.",
  rent: "Modus: Rent reminder. Check your account at https://www.getmodusam.com. Use Messages for questions. STOP to opt out.",
  owner_ticket: "Modus: A resident submitted a maintenance ticket. Sign in at https://www.getmodusam.com to review it. STOP to opt out.",
  owner_comment: "Modus: New tenant reply on a maintenance ticket. Sign in at https://www.getmodusam.com to respond. STOP to opt out.",
  owner_emergency: "Modus: URGENT. A resident reported a possible emergency. Sign in at https://www.getmodusam.com now. STOP to opt out.",
  owner_unpaid: "Modus: Some rent is still unpaid this month. Sign in at https://www.getmodusam.com to see who. STOP to opt out.",
  owner_message: "Modus: New resident message. Sign in at https://www.getmodusam.com and open Messages to respond. STOP to opt out.",
  owner_bill: "Modus: An insurance or property tax payment is coming due or overdue. Sign in at https://www.getmodusam.com for details. STOP to opt out.",
});

export async function dispatch(req, {env, rpc, send = fetch, now = Date.now}) {
  if (req.method !== "POST" || !env.ALERT_CRON_SECRET || env.ALERT_CRON_SECRET.length < 32 ||
      req.headers.get("authorization") !== "Bearer " + env.ALERT_CRON_SECRET)
    return new Response("Forbidden", {status:403});
  const mode = env.MODUS_ALERT_MODE;
  const phone = env.LANDLORD_PHONE;
  const sender = env.TWILIO_FROM_NUMBER;
  const sid = env.TWILIO_ACCOUNT_SID;
  const owner = mode === "owner"; const pilot = mode === "pilot";
  const us = /^\+1[2-9]\d{9}$/;
  if ((!pilot && !owner && !(mode === "live" && env.TENANT_SMS_ENABLED === "true")) ||
      env.TWILIO_ENABLED !== "true" || !env.MODUS_OWNER_ID || !us.test(phone) ||
      !us.test(sender) || sender === phone || !/^AC[a-f0-9]{32}$/i.test(sid) ||
      !env.TWILIO_AUTH_TOKEN || !env.SUPABASE_URL) return Response.json({disabled:true});
  const started = now();
  const totals = {queued:0,failed:0,unknown:0};
  try {
    if (!pilot && !owner) await rpc("modus_queue_rent",{});
    for (let i=0;i<(pilot ? 1 : 25) && now()-started<35000;i++) {
      const job = await rpc("modus_claim_alert",{p_mode:mode,p_owner:env.MODUS_OWNER_ID,p_phone:phone});
      if (!job) break;
      if (!Object.hasOwn(templates,job.kind) || !us.test(job.phone) || job.phone===sender ||
        (owner ? !job.kind.startsWith("owner_") || job.phone!==phone : pilot ? job.kind!=="test" || job.phone!==phone :
          job.kind==="test" || job.kind.startsWith("owner_") !== (job.phone===phone))) throw Error("Unsafe claim");
      let state="unknown", messageSid=null;
      try {
        const response = await send("https://api.twilio.com/2010-04-01/Accounts/"+sid+"/Messages.json",{
          method:"POST", redirect:"error", signal:AbortSignal.timeout(8000),
          headers:{Authorization:"Basic "+btoa(sid+":"+env.TWILIO_AUTH_TOKEN)},
          body:new URLSearchParams({From:sender,To:job.phone,Body:templates[job.kind],
            ...(owner ? {} : {StatusCallback:env.SUPABASE_URL+"/functions/v1/twilio-webhook"})}),
        });
        if (response.ok) {
          const receipt = await response.json();
          if (/^SM[a-f0-9]{32}$/i.test(receipt.sid)) { state="queued"; messageSid=receipt.sid; }
        } else if (response.status>=400 && response.status<500) state="failed";
      } catch { /* A timeout might already have charged the account. Never repeat. */ }
      await rpc("modus_finish_alert",{p_id:job.id,p_sid:messageSid,p_state:state});
      totals[state]++;
      if(state!=="queued") break;
    }
    return Response.json(totals);
  } catch { return Response.json({error:"Dispatch halted"},{status:503}); }
}
