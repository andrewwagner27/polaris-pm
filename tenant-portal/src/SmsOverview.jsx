import { useEffect, useState } from "react";
import { supabase } from "./supabase";

async function readOverview() {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const count = table => supabase.from(table).select("id", { head:true, count:"exact" });
  const tenants = () => count("tenants").or("archived.is.null,archived.eq.false");
  const outbound = () => count("messages").eq("source","sms")
    .not("sms_request_key","is",null).gte("created_at",since);
  const results = await Promise.all([
    tenants(), tenants().eq("sms_consent",true),
    outbound().eq("sms_delivery_status","delivered"),
    outbound().in("sms_delivery_status",["pending","queued","sending","sent"]),
    outbound().in("sms_delivery_status",["failed","undelivered"]),
  ]);
  return results.map(({error,count}) => {
    if (error || !Number.isInteger(count)) throw new Error("Counts unavailable");
    return count;
  });
}

export default function SmsOverview() {
  const [revision, refresh] = useState(0);
  const [counts, setCounts] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    readOverview().then(data => { if (active) setCounts(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);
  const busy = !failed && !counts;
  const [total, opted, delivered, waiting, errors] = counts || [];
  return <section aria-label="Tenant texting" style={{display:"grid",gap:14,padding:20,background:"#0B0D10",border:"1px solid #303640",borderRadius:14,color:"#B7BBC4",fontSize:14,lineHeight:1.6}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
      <h2 style={{color:"#F5F2EB",fontSize:19}}>Tenant texting</h2>
      <button disabled={busy} onClick={() => { setFailed(false); setCounts(null); refresh(n => n+1); }}
        style={{background:"transparent",color:"#C9A968",border:"1px solid #514635",borderRadius:8,padding:"8px 14px",cursor:"pointer"}}>Refresh</button>
    </div>
    <strong style={{color:"#C9A968"}}>{import.meta.env.VITE_TENANT_SMS_ENABLED === "true"
      ? "Text option enabled in Messages" : "Text option off in Messages"}</strong>
    <p>These counts cover all properties you can access. Opt-in alone does not confirm carrier approval or permission to send.</p>
    {busy && <p role="status">Checking consent and delivery…</p>}
    {failed && <p role="alert">Couldn’t load texting activity. Refresh to try again.</p>}
    {counts && <>
      <p><strong style={{color:"#F5F2EB"}}>{opted} of {total}</strong> active tenant records have SMS consent.</p>
      <h3 style={{fontSize:14,color:"#F5F2EB"}}>Outbound texts · Last 30 days</h3>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:12}}>
        {[["Delivered",delivered],["Unconfirmed",waiting],["Failed or undelivered",errors]].map(([title,value]) =>
          <div key={title} style={{background:"#15191F",border:"1px solid #303640",borderRadius:12,padding:16}}>
            <strong style={{display:"block",fontSize:26,color: value && title.startsWith("Failed") ? "#FFA99C" : "#F5F2EB"}}>{value}</strong>
            {title}
          </div>)}
      </div>
      <p>Unconfirmed includes queued and sent texts without a final delivery receipt. Check the conversation before resending.</p>
    </>}
  </section>;
}
