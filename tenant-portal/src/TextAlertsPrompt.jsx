import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { clearTenantCache } from "./useTenant";
import { shouldAskAboutTexts } from "./lib/textPrompt";

const BUTTON = { minHeight:44, padding:"0 18px", borderRadius:12, font:"inherit", fontSize:14, fontWeight:600, cursor:"pointer", border:"1px solid #7A5C12" };

// One-time question on the tenant home screen. Nothing is saved until the tenant taps an answer.
export default function TextAlertsPrompt({ row }) {
  const navigate = useNavigate();
  const [answer, setAnswer] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (answer === "no" || (!answer && !shouldAskAboutTexts(row))) return null;

  async function save(enabled) {
    setSaving(true);
    setError("");
    try {
      const { data, error: failed } = await supabase.rpc("set_my_sms_consent", {
        p_tenant: row.id, p_enabled: enabled, p_phone: row.phone, p_method: "tenant-settings",
      });
      if (failed || data !== enabled) throw new Error(failed?.message);
      clearTenantCache();
      setAnswer(enabled ? "yes" : "no");
    } catch (e) {
      setError(/START/.test(e.message) ? "This number has stopped Modus texts. Text START to the Modus number, then try again." :
        /unique/.test(e.message) ? "Someone else is using this mobile number in Modus. Update your number in your profile, then try again." :
        "We couldn’t save your answer. Please try again.");
    } finally { setSaving(false); }
  }

  const card = { background:"#FFFFFF", border:"1px solid #C9A96E", borderRadius:16, padding:"20px 22px", marginBottom:20, fontSize:14, lineHeight:1.55, color:"#52525B" };
  if (answer === "yes") return (
    <div role="status" style={card}><strong style={{ color:"#15803D" }}>You’re signed up for texts.</strong> You can turn them off anytime in your profile, or by replying STOP.</div>
  );
  return (
    <section aria-labelledby="text-prompt" style={card}>
      <h2 id="text-prompt" style={{ margin:"0 0 4px", fontSize:17, fontWeight:600, color:"#18181B" }}>Want texts about repairs, messages and rent?</h2>
      <p style={{ margin:"0 0 14px" }}>
        We’ll text your mobile ending in <strong style={{ color:"#18181B" }}>{row.phone.replace(/\D/g, "").slice(-4)}</strong>.{" "}
        <button type="button" onClick={() => navigate("/account")} style={{ minHeight:44, padding:0, background:"none", border:"none", font:"inherit", color:"#7A5C12", textDecoration:"underline", cursor:"pointer" }}>Wrong number?</button>
      </p>
      {error && <p role="alert" style={{ margin:"0 0 12px", color:"#B91C1C" }}>{error}</p>}
      <div style={{ display:"flex", flexWrap:"wrap", gap:10 }}>
        <button type="button" disabled={saving} aria-describedby="text-prompt-terms" onClick={() => save(true)} style={{ ...BUTTON, background:"#7A5C12", color:"#FFFFFF", opacity:saving ? 0.6 : 1 }}>Yes, text me</button>
        <button type="button" disabled={saving} onClick={() => save(false)} style={{ ...BUTTON, background:"transparent", color:"#7A5C12", borderColor:"#D9CBA8", opacity:saving ? 0.6 : 1 }}>No thanks</button>
      </div>
      <p id="text-prompt-terms" style={{ margin:"14px 0 0", fontSize:13, color:"#6B6B73" }}>
        By tapping “Yes, text me”, I agree to optional Modus text alerts about new messages, maintenance updates and rent reminders at this mobile number. Frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for help. Text replies are not a support channel.{" "}
        <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy policy</a> · <a href="/terms" target="_blank" rel="noopener noreferrer">Terms</a>
      </p>
    </section>
  );
}
