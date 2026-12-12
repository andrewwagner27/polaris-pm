import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { clearTenantCache } from "./useTenant";

const C = {
  bg:       "#0B0D10",
  surface:  "#111316",
  raised:   "#181C21",
  border:   "#262B33",
  text:     "#F5F2EB",
  textSub:  "#B7BBC4",
  textMuted:"#9298A3",
  gold:     "#C9A968",
  goldDim:  "#7A5C2E",
  blue:     "#6AAEF0",
  red:      "#F07070",
};

function ModusMark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none">
      <path d="M6 33V10L20 27L34 10V33" stroke={C.gold} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M6 10L20 27L34 10" stroke={C.goldDim} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

function Spinner() {
  return <span style={{ width:16,height:16,border:"2px solid rgba(201,169,110,0.3)",borderTopColor:C.gold,borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite" }}/>;
}

function Input({ value, onChange, placeholder, type="text", onKeyDown, id, autoComplete, required }) {
  const [focused, setFocused] = useState(false);
  return (
    <input id={id} name={id} autoComplete={autoComplete} required={required} type={type} value={value} onChange={onChange} placeholder={placeholder} onKeyDown={onKeyDown}
      onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
      style={{ width:"100%",padding:"11px 14px",fontSize:14,border:`1px solid ${focused?C.gold:C.border}`,borderRadius:8,background:C.raised,color:C.text,outline:"none",boxSizing:"border-box",fontFamily:"var(--m-font)",boxShadow:focused?"0 0 0 3px rgba(201,169,110,0.08)":"none",transition:"border-color 0.15s" }}
    />
  );
}

function FieldLabel({ children, htmlFor }) {
  return <label htmlFor={htmlFor} style={{ fontSize:12,fontWeight:600,color:C.textSub,display:"block",marginBottom:6 }}>{children}</label>;
}

export default function LoginScreen({ onSuccess }) {
  const navigate  = useNavigate();
  const [email,    setEmail]    = useState("");
  const [password, setPassword] = useState("");
  const [showPw,   setShowPw]   = useState(false);
  const [loading,  setLoading]  = useState(false);
  const [error,    setError]    = useState("");

  async function handleSubmit() {
    if (!email||!password) { setError("Please enter your email and password."); return; }
    setLoading(true); setError("");
    clearTenantCache();   // never show a previous user's cached profile after this sign-in
    const { data, error:authError } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (authError) { setError(authError.message); return; }
    if (onSuccess) onSuccess(data.user);
    else if ((data.user?.user_metadata?.tenant_setup || data.user?.user_metadata?.invited) && !data.user.user_metadata.onboarding_complete) {
      const id = data.user.user_metadata.tenant_setup?.tenantId || data.user.user_metadata.tenant_id;
      navigate(id ? "/onboarding?tenant_id=" + encodeURIComponent(id) : "/onboarding");
    } else navigate("/home");
  }

  return (
    <div style={{ width:"100%",fontFamily:"var(--m-font)",background:C.bg,minHeight:"100vh",display:"flex",flexDirection:"column" }}>
      <style>{`
        
        @keyframes spin { to { transform: rotate(360deg); } }
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
        body{background:#0B0D10;}
      `}</style>

      {/* Header */}
      <div style={{ padding:"48px 24px 40px",textAlign:"center",borderBottom:`1px solid ${C.border}` }}>
        <div style={{ display:"flex",justifyContent:"center",marginBottom:16 }}>
          <ModusMark size={36}/>
        </div>
        <div style={{ fontFamily:"var(--m-font-brand)",fontSize:20,fontWeight:600,color:C.text,letterSpacing:"0.1em" }}>MODUS</div>
        <div style={{ fontSize:9,color:C.textMuted,letterSpacing:"0.18em",marginTop:2,marginBottom:14 }}>PROPERTY MANAGEMENT</div>
        <div style={{ fontSize:14,color:C.textSub,lineHeight:1.6 }}>
          Pay rent, submit requests,<br/>and message your property manager
        </div>
      </div>

      {/* Card */}
      <div style={{ flex:1,display:"flex",alignItems:"flex-start",justifyContent:"center",padding:"0 24px 40px" }}>
        <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:"0 0 14px 14px",width:"100%",maxWidth:420,padding:"28px 28px 32px",borderTop:"none" }}>

          {/* Sign in form */}
          <div style={{ fontSize:16,fontWeight:600,color:C.text,marginBottom:20 }}>Sign in</div>

          {error&&(
            <div style={{ background:"rgba(224,85,85,0.1)",border:`1px solid rgba(224,85,85,0.2)`,borderRadius:8,padding:"10px 14px",marginBottom:18,fontSize:13,color:C.red }}>{error}</div>
          )}

          <div style={{ marginBottom:14 }}>
            <FieldLabel htmlFor="tenant-login-email">Email</FieldLabel>
            <Input id="tenant-login-email" autoComplete="email" required value={email} onChange={e=>{setEmail(e.target.value);setError("");}} placeholder="you@email.com" type="email" onKeyDown={e=>e.key==="Enter"&&handleSubmit()}/>
          </div>

          <div style={{ marginBottom:8 }}>
            <FieldLabel htmlFor="tenant-login-password">Password</FieldLabel>
            <div style={{ position:"relative" }}>
              <Input id="tenant-login-password" autoComplete="current-password" required value={password} onChange={e=>{setPassword(e.target.value);setError("");}} placeholder="••••••••" type={showPw?"text":"password"} onKeyDown={e=>e.key==="Enter"&&handleSubmit()}/>
              <button type="button" aria-label={showPw ? "Hide password" : "Show password"} aria-pressed={showPw} aria-controls="tenant-login-password" onClick={()=>setShowPw(v=>!v)} style={{ position:"absolute",right:2,top:"50%",transform:"translateY(-50%)",width:44,height:44,background:"none",border:"none",cursor:"pointer",fontSize:14,color:C.textMuted,padding:0 }}>
                {showPw?"○":"●"}
              </button>
            </div>
          </div>

          <div style={{ textAlign:"right",marginBottom:22 }}>
            <button onClick={()=>navigate("/forgot-password")} style={{ fontSize:12,color:"#C9A968",background:"none",border:"none",cursor:"pointer",fontFamily:"var(--m-font)",padding:"0 4px",minHeight:44,transition:"color 0.15s" }}
              onMouseOver={e=>e.currentTarget.style.color=C.gold}
              onMouseOut={e=>e.currentTarget.style.color="#C9A968"}
            >Forgot password?</button>
          </div>

          <button onClick={handleSubmit} disabled={loading} style={{ width:"100%",minHeight:48,padding:"12px",border:`1px solid ${C.goldDim}`,borderRadius:8,fontSize:14,fontWeight:500,background:loading?"rgba(201,169,110,0.07)":"transparent",color:C.gold,cursor:loading?"not-allowed":"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:8,fontFamily:"var(--m-font)",transition:"background 0.15s",opacity:loading?0.7:1 }}
            onMouseOver={e=>!loading&&(e.currentTarget.style.background="rgba(201,169,110,0.07)")}
            onMouseOut={e=>!loading&&(e.currentTarget.style.background="transparent")}
          >
            {loading?<><Spinner/> Signing in…</>:"Sign in →"}
          </button>

          {/* Invite only notice */}
          <div style={{ marginTop:24,padding:"14px 16px",background:C.raised,border:`1px solid ${C.border}`,borderRadius:8,display:"flex",alignItems:"flex-start",gap:10 }}>
            <div style={{ width:6,height:6,borderRadius:"50%",background:C.goldDim,flexShrink:0,marginTop:5 }}/>
            <div>
              <div style={{ fontSize:12,fontWeight:500,color:C.textSub,marginBottom:2 }}>Access by invite only</div>
              <div style={{ fontSize:11,color:C.textMuted,lineHeight:1.5 }}>
                Don't have an account? Contact your property manager to receive an invitation.
              </div>
            </div>
          </div>

          <div style={{ textAlign:"center",marginTop:20,paddingTop:20,borderTop:`1px solid ${C.border}` }}>
            <button type="button" onClick={()=>navigate("/landlord/login")} style={{ minHeight:44,fontSize:13,color:C.textSub,background:"none",border:"none",cursor:"pointer",fontFamily:"var(--m-font)",transition:"color 0.15s" }}
              onMouseOver={e=>e.currentTarget.style.color=C.gold}
              onMouseOut={e=>e.currentTarget.style.color=C.textSub}
            >Landlord? Sign in here →</button>
          </div>
        </div>
      </div>
    </div>
  );
}
