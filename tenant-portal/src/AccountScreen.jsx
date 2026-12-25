import { useState, useEffect, useId } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { useTenant, clearTenantCache } from "./useTenant";
import TenantLayout from "./TenantLayout";
import { normalizeTenantPhone } from "./lib/tenantSetup";
import TenantPageLoading from "./ui/TenantPageLoading";

const C = {
  bg:"#F5F3EE",surface:"#FFFFFF",raised:"#F8F7F4",border:"#E4E1DA",
  text:"#18181B",textSub:"#52525B",textMuted:"#6B6B73",
  gold:"#7A5C12",goldBg:"#FBF6EC",goldDim:"#C9A96E",blue:"#1D4ED8",green:"#15803D",red:"#B91C1C",amber:"#92400E",
};

function fmtDate(d) {
  if (!d) return "—";
  return new Date(d+"T00:00:00").toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"});
}

function InputField({ label, value, onChange, type="text", placeholder, readOnly=false, autoComplete }) {
  const [focused, setFocused] = useState(false), id = useId();
  return (
    <div style={{ marginBottom:16 }}>
      <label htmlFor={id} style={{ fontSize:13,fontWeight:600,color:C.textSub,display:"block",marginBottom:6 }}>{label}</label>
      <input id={id} type={type} autoComplete={autoComplete} value={value} onChange={e=>onChange&&onChange(e.target.value)} placeholder={placeholder} readOnly={readOnly}
        onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
        style={{ width:"100%",padding:"11px 14px",fontSize:14,border:`1px solid ${readOnly?C.border:focused?C.gold:C.border}`,borderRadius:8,background:readOnly?C.bg:C.raised,color:readOnly?C.textMuted:C.text,outline:"none",boxSizing:"border-box",fontFamily:"var(--m-font)",transition:"border-color 0.15s",cursor:readOnly?"default":"text" }}/>
    </div>
  );
}

const VIEWS = ["Settings & Profile","Lease","Inspections"];

export default function AccountScreen() {
  const navigate = useNavigate();
  const { tenant, user, loading } = useTenant();
  const [view, setView] = useState("Settings & Profile");

  // Profile fields
  const [name,     setName]     = useState("");
  const [phone,    setPhone]    = useState("");
  const [email,    setEmail]    = useState("");
  const [saving,   setSaving]   = useState(false);
  const [saved,    setSaved]    = useState(false);

  // Password
  const [newPw,    setNewPw]    = useState("");
  const [confirmPw,setConfirmPw]= useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg,    setPwMsg]    = useState("");

  // Notifications
  const [smsConsent, setSmsConsent] = useState(false);
  const [smsConsentSaving, setSmsConsentSaving] = useState(false);
  const [smsError, setSmsError] = useState("");
  const [savedPhone, setSavedPhone] = useState("");
  const needsPhone = !normalizeTenantPhone(savedPhone) ||
    normalizeTenantPhone(phone) !== normalizeTenantPhone(savedPhone);
  const smsDisabled = saving || smsConsentSaving || (!smsConsent && needsPhone);

  useEffect(() => {
    if (tenant) {
      setName(tenant.name || "");
      setPhone(tenant.phone === "—" ? "" : tenant.phone || "");
      setSavedPhone(tenant.raw?.phone || "");
      setEmail(tenant.email || "");
      setSmsConsent(tenant.raw?.sms_consent === true);
    }
  }, [tenant]);

  async function saveProfile() {
    setSaving(true); setSaved(false);
    const { data, error } = await supabase.from("tenants").update({ name, phone }).eq("id", tenant.id).select("*").single();
    if (error) { setSaving(false); setSmsError("Could not save your contact details."); return; }
    setSmsConsent(data.sms_consent === true);
    setSavedPhone(data.phone || "");
    setSmsError("");
    clearTenantCache();
    setSaving(false); setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  async function toggleSmsConsent(newValue) {
    setSmsConsentSaving(true);
    setSmsError("");
    try {
      const { data, error } = await supabase.rpc("set_my_sms_consent", {
        p_tenant: tenant.id, p_enabled: newValue, p_phone: savedPhone, p_method: "tenant-settings",
      });
      if (error || data !== newValue) throw error;
      setSmsConsent(data);
      clearTenantCache();
    } catch (error) {
      setSmsError(error?.message?.includes("Reply START") ? "Reply START to the Modus number, then opt in again." :
        "Could not save this preference. Check your saved mobile number or contact management.");
    } finally { setSmsConsentSaving(false); }
  }

  async function changePassword() {
    if (newPw !== confirmPw) { setPwMsg("Passwords don't match."); return; }
    if (newPw.length < 8) { setPwMsg("Password must be at least 8 characters."); return; }
    setPwSaving(true); setPwMsg("");
    const { error } = await supabase.auth.updateUser({ password: newPw });
    setPwSaving(false);
    setPwMsg(error ? "Error: " + error.message : "Password updated successfully.");
    if (!error) { setNewPw(""); setConfirmPw(""); }
  }

  const initials = (tenant?.name||"T").split(" ").map(w=>w[0]).join("").slice(0,2).toUpperCase();

  if (loading) return <TenantPageLoading/>;

  return (
    <TenantLayout tenantName={tenant?.name||"Tenant"}>
      <style>{`
        
        *,*::before,*::after{box-sizing:border-box;}
      `}</style>

      <div style={{ background:C.bg,minHeight:"100vh",color:C.text,fontFamily:"var(--m-font)",padding:"24px 16px 80px" }}>

        {/* Header */}
        <div style={{ marginBottom:20 }}>
          <div style={{ fontSize:12,color:C.textMuted,marginBottom:5 }}>Account</div>
          <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-title)",fontWeight:600,color:C.text,lineHeight:1 }}>{tenant?.name||"Tenant"}</div>
          <div style={{ fontSize:13,color:C.textSub,marginTop:4 }}>Unit {tenant?.unit||"—"} · {tenant?.property||"—"}</div>
        </div>

        {/* Top tab bar */}
        <div style={{ display:"flex",gap:4,background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"6px",marginBottom:20,overflowX:"auto" }}>
          {VIEWS.map(v => (
            <button key={v} onClick={()=>setView(v)}
              style={{ flex:"1 0 auto",minHeight:44,padding:"10px 10px",textAlign:"center",background:view===v?`rgba(139,105,20,0.08)`:"transparent",border:`1px solid ${view===v?C.goldDim:"transparent"}`,borderRadius:7,color:view===v?C.gold:C.textSub,fontSize:13,fontWeight:view===v?500:400,cursor:"pointer",fontFamily:"var(--m-font)",transition:"all 0.12s",whiteSpace:"nowrap",minWidth:0 }}>
              {v}
            </button>
          ))}
        </div>

        {/* Main panel */}
        <div>

            {/* ── Settings & Profile ── */}
            {view === "Settings & Profile" && (
              <div style={{ display:"flex",flexDirection:"column",gap:16 }}>

                {/* Avatar + name */}
                <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"24px" }}>
                  <div style={{ display:"flex",alignItems:"center",gap:16,marginBottom:24 }}>
                    <div style={{ width:56,height:56,borderRadius:"50%",background:`${C.gold}22`,border:`1px solid ${C.goldDim}`,color:C.gold,display:"flex",alignItems:"center",justifyContent:"center",fontSize:18,fontWeight:600 }}>{initials}</div>
                    <div>
                      <div style={{ fontSize:16,fontWeight:600,color:C.text }}>{tenant?.name||"Tenant"}</div>
                      <div style={{ fontSize:12,color:C.textMuted,marginTop:2 }}>{tenant?.email}</div>
                    </div>
                  </div>
                  <InputField label="Full Name" value={name} onChange={setName} autoComplete="name" placeholder="Your full name" />
                  <InputField label="Phone" value={phone} onChange={setPhone} type="tel" autoComplete="tel" placeholder="(555) 000-0000" />
                  <InputField label="Email" value={email} readOnly placeholder="—" />
                  <button onClick={saveProfile} disabled={saving || smsConsentSaving}
                    style={{ minHeight:44,padding:"10px 20px",background:C.gold,border:"none",borderRadius:8,color:"#FFFFFF",fontSize:13,fontWeight:500,cursor:"pointer",fontFamily:"var(--m-font)",opacity:saving?0.7:1 }}>
                    {saving?"Saving…":saved?"Saved ✓":"Save Changes"}
                  </button>
                </div>

                {/* Password */}
                <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"24px" }}>
                  <div style={{ fontSize:13,fontWeight:600,color:C.text,marginBottom:16 }}>Change Password</div>
                  <InputField label="New Password" value={newPw} onChange={setNewPw} autoComplete="new-password" type="password" placeholder="Min. 8 characters" />
                  <InputField label="Confirm Password" value={confirmPw} onChange={setConfirmPw} autoComplete="new-password" type="password" placeholder="Confirm new password" />
                  {pwMsg && <div role="status" style={{ fontSize:13,color:pwMsg.includes("successfully")?C.green:C.red,marginBottom:10 }}>{pwMsg}</div>}
                  <button onClick={changePassword} disabled={pwSaving}
                    style={{ minHeight:44,padding:"10px 20px",background:"transparent",border:`1px solid ${C.gold}`,borderRadius:8,color:C.gold,fontSize:13,fontWeight:500,cursor:"pointer",fontFamily:"var(--m-font)",opacity:pwSaving?0.7:1 }}>
                    {pwSaving?"Updating…":"Update Password"}
                  </button>
                </div>

                {/* Notification preferences */}
                <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"24px" }}>
                  <div style={{ fontSize:13,fontWeight:600,color:C.text,marginBottom:16 }}>Notification Preferences</div>
                  <div style={{ padding:"12px 0",borderBottom:`1px solid ${C.border}` }}>
                    <div style={{ fontSize:13,color:C.text }}>Email</div>
                    <div style={{ fontSize:13,lineHeight:1.55,color:C.textSub,marginTop:5,maxWidth:380 }}>Receipts, repair updates and rent notices are always emailed to you.</div>
                  </div>
                  <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between",padding:"12px 0",borderBottom:`1px solid ${C.border}` }}>
                    <div>
                      <div style={{ fontSize:13,color:C.text }}>SMS text messages</div>
                      <div id="sms-details" style={{ fontSize:13,lineHeight:1.55,color:C.textSub,marginTop:5,maxWidth:380,paddingRight:12 }}>
                        {savedPhone && <strong style={{display:"block"}}>Saved number ending in {savedPhone.replace(/\D/g,"").slice(-4)}</strong>}
                        {smsConsent
                          ? "You opted in to Modus texts. Reply STOP to unsubscribe or HELP for help."
                          : "I agree to optional Modus text alerts about new messages, maintenance updates and rent reminders at my saved mobile number. Frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for help."}
                        {" "}Use Modus Messages for questions. Text replies are not a support channel.
                        {" "}<a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy policy</a> · <a href="/terms" target="_blank" rel="noopener noreferrer">Terms</a>
                        {smsError && <div role="alert" style={{color:C.red}}>{smsError}</div>}
                        {needsPhone && <div role="status" style={{color:C.amber,marginTop:6}}>
                          {smsConsent ? "Changing your saved number turns off texts. You can still opt out now." : "Save a valid mobile number in your profile before opting in."}
                        </div>}
                      </div>
                    </div>
                    <button type="button" role="switch" aria-label="SMS text messages" aria-describedby="sms-details" aria-checked={smsConsent} disabled={smsDisabled} onClick={()=>toggleSmsConsent(!smsConsent)}
                      style={{ width:52,height:44,padding:0,border:"none",background:"none",cursor:smsDisabled?"not-allowed":"pointer",display:"flex",alignItems:"center",justifyContent:"flex-end",flexShrink:0,opacity:smsDisabled?0.6:1 }}>
                      <span style={{ width:44,height:24,borderRadius:12,background:smsConsent?C.gold:"#A8A296",transition:"background 0.2s",position:"relative" }}>
                        <span style={{ position:"absolute",top:3,left:smsConsent?23:3,width:18,height:18,borderRadius:"50%",background:"#fff",transition:"left 0.2s" }}/>
                      </span>
                    </button>
                  </div>
                </div>

                {/* Sign out */}
                <button onClick={async()=>{ clearTenantCache(); await supabase.auth.signOut(); navigate("/login"); }}
                  style={{ padding:"11px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,color:C.red,fontSize:13,fontWeight:500,cursor:"pointer",fontFamily:"var(--m-font)",width:"100%" }}>
                  Sign Out
                </button>
              </div>
            )}

            {/* ── Lease ── */}
            {view === "Lease" && (
              <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"28px" }}>
                <div style={{ fontSize:13,fontWeight:600,color:C.text,marginBottom:20 }}>Lease Details</div>
                {[
                  ["Tenant Name",    tenant?.name||"—"],
                  ["Unit",           `Unit ${tenant?.unit||"—"}`],
                  ["Property",       tenant?.property||"—"],
                  ["Lease Start",    fmtDate(tenant?.leaseStart)],
                  ["Lease End",      fmtDate(tenant?.leaseEnd)],
                  ["Monthly Rent",   tenant?.rent ? `$${Number(tenant.rent).toLocaleString()}` : "—"],
                  ["Security Deposit", tenant?.raw?.security_deposit ? `$${Number(tenant.raw.security_deposit).toLocaleString()}` : "—"],
                ].map(([label,val])=>(
                  <div key={label} style={{ display:"flex",justifyContent:"space-between",alignItems:"center",padding:"13px 0",borderBottom:`1px solid ${C.border}` }}>
                    <span style={{ fontSize:12,color:C.textMuted }}>{label}</span>
                    <span style={{ fontSize:13,fontWeight:500,color:C.text }}>{val}</span>
                  </div>
                ))}
                <div style={{ marginTop:20,padding:"14px 16px",background:C.raised,borderRadius:8,fontSize:12,color:C.textSub }}>
                  For lease documents, contact Modus Property Management.
                </div>
              </div>
            )}

            {/* ── Inspections ── */}
            {view === "Inspections" && (
              <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"28px",textAlign:"center" }}>
                <div style={{ fontSize:13,fontWeight:600,color:C.text,marginBottom:12 }}>Move-In Inspection</div>
                <div style={{ fontSize:13,color:C.textSub,marginBottom:20 }}>View or complete your move-in inspection report.</div>
                <button onClick={()=>navigate("/inspection")}
                  style={{ padding:"11px 24px",background:"transparent",border:`1px solid ${C.gold}`,borderRadius:8,color:C.gold,fontSize:13,fontWeight:500,cursor:"pointer",fontFamily:"var(--m-font)" }}>
                  Open Inspection →
                </button>
              </div>
            )}
        </div>
      </div>
    </TenantLayout>
  );
}
