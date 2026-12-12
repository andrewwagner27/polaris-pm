import TenantLayout from "../TenantLayout";

// First load of a tenant screen: the menu stays in place and only the content area waits.
export default function TenantPageLoading() {
  return (
    <TenantLayout>
      <style>{`@keyframes m-shimmer{0%{opacity:.35}50%{opacity:.65}100%{opacity:.35}}@media (prefers-reduced-motion:reduce){.t-wait *{animation:none!important;}}`}</style>
      <div className="t-wait" role="status" aria-label="Loading" style={{ padding:"24px 16px", maxWidth:820, margin:"0 auto" }}>
        <div style={{ height:28,width:"45%",borderRadius:8,background:"#EAE6DE",animation:"m-shimmer 1.5s ease-in-out infinite",marginBottom:24 }}/>
        {[0,1,2].map(i=>(
          <div key={i} style={{ height:72,borderRadius:12,background:"#FFFFFF",border:"1px solid #EAE6DE",animation:"m-shimmer 1.5s ease-in-out infinite",marginBottom:12,animationDelay:`${i*.08}s` }}/>
        ))}
      </div>
    </TenantLayout>
  );
}
