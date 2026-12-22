import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { C } from "./lib/landlordTheme";

const SWITCH = {minHeight:44,padding:"0 16px",background:"transparent",color:C.gold,border:`1px solid ${C.borderStrong}`,borderRadius:8,fontWeight:600,cursor:"pointer"};

async function readOverview() {
  const count = table => supabase.from(table).select("id", { head:true, count:"exact" });
  const tenants = () => count("tenants").or("archived.is.null,archived.eq.false");
  const [results, preference] = await Promise.all([
    Promise.all([tenants().eq("status","active"),tenants().eq("status","active").eq("sms_consent",true)]),
    supabase.rpc("modus_alert_preferences",{action:"read"}),
  ]);
  if (preference.error || !preference.data) throw new Error("Unavailable");
  const counts = results.map(({error,count}) => {
    if (error || !Number.isInteger(count)) throw new Error("Counts unavailable");
    return count;
  });
  return {counts:[...counts,...(preference.data.counts || [0,0,0])], prefs:preference.data};
}

function OwnerCheck(){
  const [result,update]=useState(null);
  const [busy,setBusy]=useState(false);
  async function check(send=false){
    setBusy(true);
    try{
      const {data:{session}}=await supabase.auth.getSession();
      if(!session?.access_token)return;
      const r=await fetch("/api/admin?_route=owner-sms-check",{
        method:send?"POST":"GET",headers:{Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"},
        body:send?JSON.stringify({confirm:"one-owner-test"}):undefined
      });
      update(await r.json());
    }catch{update({state:"unknown"});}
    finally{setBusy(false);}
  }
  useEffect(()=>{check();},[]);
  if(!result)return null;
  return <div style={{padding:16,border:`1px solid ${C.border}`,borderRadius:10}}>
    <strong>One-time owner test</strong>
    <p>{result.last4?"Owner mobile ending in "+result.last4+" · Sender ending in "+result.sender:"No eligible test number confirmed"}</p>
    <p role="status">Test status: {result.state} {result.code}</p>
    <p>No recurring alerts. No tenant texts. Message and data rates may apply.</p>
    <button disabled={busy} style={{padding:10,marginTop:10}} onClick={()=>check(result.state==="ready")}>
      {result.state==="ready"?"Send one owner test text":"Check test status"}
    </button>
  </div>;
}

export default function SmsOverview() {
  const [revision, refresh] = useState(0);
  const [overview, setCounts] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    readOverview().then(data => { if (active) setCounts(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);
  const [working,setWorking] = useState(false);
  const [notice,setNotice] = useState("");
  const {counts,prefs}=overview||{};
  async function change(action) {
    setWorking(true);
    setNotice("");
    try {
      const {data,error}=await supabase.rpc("modus_alert_preferences",{action});
      if(error || !data?.last4) throw new Error(error?.message);
      setNotice(action==="test" ? "One test queued. Refresh to check for a delivery receipt." : "Preference saved.");
      refresh(n=>n+1);
    } catch (e) {
      setNotice(action==="test" ? "Could not queue a test. Only one test per hour is allowed." :
        /blocked/.test(e.message) ? "This mobile has stopped Modus texts. Text START to the Modus number, then try again." : "Could not save. Nothing was changed. Please try again.");
    } finally { setWorking(false); }
  }
  async function switchTenants(on) {
    setWorking(true);
    setNotice("");
    const {error}=await supabase.rpc("modus_tenant_texts",{p_on:on});
    setNotice(error ? "Could not change tenant texts. Nothing was changed." : on ? "Tenant texts are on." : "Tenant texts are off.");
    setAsking(false);
    setWorking(false);
    if(!error) refresh(n=>n+1);
  }
  const [asking,setAsking] = useState(false);
  const busy = !failed && !counts;
  const [total, opted, delivered, waiting, errors] = counts || [];
  return <section aria-label="Tenant texting" style={{display:"grid",gap:14,padding:20,background:C.bg,border:`1px solid ${C.border}`,borderRadius:14,color:C.textSub,fontSize:14,lineHeight:1.6}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
      <h2 style={{color:C.text,fontSize:19}}>Tenant texting</h2>
      <button disabled={busy} onClick={() => { setFailed(false); setCounts(null); refresh(n => n+1); }}
        style={{background:"transparent",color:C.gold,border:`1px solid ${C.borderStrong}`,borderRadius:8,padding:"8px 14px",cursor:"pointer"}}>Refresh</button>
    </div>
    {prefs && <strong style={{color:C.gold}}>{prefs.mode==="owner" ? (prefs.enabled ? "Owner alerts on · Tenant alerts off" : "Owner alerts off · Tenant alerts off") : prefs.mode==="pilot" ? "Owner test only · Tenant alerts off" :
      prefs.mode==="live" ? (prefs.enabled ? "Owner alerts on · Tenant texts on" : "Owner alerts off · Tenant texts on") : "Notification queue off"}</strong>}
    {prefs?.mode==="off" && !prefs.last4 && <OwnerCheck/>}
    {prefs?.last4 && <div style={{padding:18,border:`1px solid ${C.border}`,borderRadius:10,display:"grid",gap:12}}>
      <h3 style={{fontSize:16,color:C.text}}>Owner alerts · Mobile ending in {prefs.last4}</h3>
      <label style={{display:"flex",alignItems:"start",gap:10}}>
        <input type="checkbox" checked={!!prefs.enabled} disabled={working}
          style={{marginTop:5,accentColor:C.gold}} onChange={e=>change(e.target.checked?"enable":"disable")}/>
        I agree to optional Modus text alerts for new maintenance tickets, tenant messages, ticket replies, resident emergencies, unpaid rent, and requested test alerts. Frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for help.
      </label>
      <p>Use Modus Messages for support. Text replies are not a support channel.{" "}
        <a style={{color:C.gold}} href="/privacy" target="_blank" rel="noreferrer">Privacy policy</a> ·{" "}
        <a style={{color:C.gold}} href="/terms" target="_blank" rel="noreferrer">Terms</a></p>
      {prefs.mode==="pilot" && <button style={{padding:10,borderRadius:8}} disabled={!prefs.enabled||working}
        onClick={()=>change("test")}>Send one test to my phone</button>}

      {notice && <p role="status">{notice}</p>}
    </div>}
    {prefs?.tested && ["owner","live"].includes(prefs.mode) && counts && <div style={{padding:18,border:`1px solid ${C.border}`,borderRadius:10,display:"grid",gap:10}}>
      <h3 style={{fontSize:16,color:C.text}}>Tenant texts · {prefs.mode==="live" ? "On" : "Off"}</h3>
      <p>Tenants who agreed to texts are told about a new message from management, an update to their repair, and rent still unpaid on the 5th. Payment receipts and failed payments go by email.</p>
      {prefs.mode==="live" ? <button disabled={working} style={{...SWITCH,justifySelf:"start"}} onClick={()=>switchTenants(false)}>Turn off tenant texts</button>
        : !asking ? <button disabled={working} style={{...SWITCH,justifySelf:"start"}} onClick={()=>setAsking(true)}>Turn on tenant texts</button>
        : <div role="group" aria-label="Confirm tenant texts" style={{display:"flex",flexWrap:"wrap",gap:10,alignItems:"center"}}>
            <span style={{color:C.text}}>Start texting {opted} {opted===1 ? "tenant" : "tenants"}?</span>
            <button disabled={working} style={{...SWITCH,background:C.gold,color:C.surface}} onClick={()=>switchTenants(true)}>Yes, turn on</button>
            <button disabled={working} style={SWITCH} onClick={()=>setAsking(false)}>Cancel</button>
          </div>}
      {notice && <p role="status">{notice}</p>}
    </div>}
    {busy && <p role="status">Checking consent and delivery…</p>}
    {failed && <p role="alert">Couldn’t load texting activity. Refresh to try again.</p>}
    {counts && <>
      <p><strong style={{color:C.text}}>{opted} of {total}</strong> active tenant records have SMS consent.</p>
      {prefs.last4 && <>
      <h3 style={{fontSize:14,color:C.text}}>Outbound texts · Last 30 days</h3>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:12}}>
        {[["Delivered",delivered],["Unconfirmed",waiting],["Failed or undelivered",errors]].map(([title,value]) =>
          <div key={title} style={{background:C.surface,border:`1px solid ${C.border}`,borderRadius:12,padding:16}}>
            <strong style={{display:"block",fontSize:26,color: value && title.startsWith("Failed") ? C.red : C.text}}>{value}</strong>
            {title}
          </div>)}
      </div>
      <p>Unconfirmed includes queued and sent texts without a final delivery receipt. Check the conversation before resending.</p></>}
    </>}
  </section>;
}
