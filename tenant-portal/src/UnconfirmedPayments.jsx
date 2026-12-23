import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { C } from "./lib/landlordTheme";

const usd = (cents) => (Number(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const when = (d) => new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const btn = { minHeight: 44, padding: "0 16px", borderRadius: 8, fontSize: 13, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" };

// Payments Modus sent to Stripe without learning the outcome. The home can't pay online until each one is settled, so
// nobody is debited twice. Nothing shows when there are none.
export default function UnconfirmedPayments() {
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(null);
  const [said, setSaid] = useState({});       // token → last answer
  const [reason, setReason] = useState("");
  const load = useCallback(() => supabase.rpc("payment_submissions_to_review").then(({ data, error }) => { if (!error) setRows(data || []); }), []);
  useEffect(() => { load(); }, [load]);

  async function act(token, action) {
    setBusy(token);
    let answer;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch("/api/reconcile-payment", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify({ token, action, note: reason }) });
      const j = await r.json();
      answer = r.ok ? j : { error: j.error || "That didn't work. Please try again." };
    } catch { answer = { error: "Modus could not be reached. Please try again." }; }
    setBusy(null);
    setSaid((s) => ({ ...s, [token]: { ...s[token], error: null, ...answer } }));
    if (["recorded", "no_debit", "released"].includes(answer.state)) setReason("");
  }

  if (!rows.length) return null;
  const DONE = { recorded: "Stripe has this payment. It is now recorded in Modus.", no_debit: "No debit was made. The tenant can pay again.", released: "Released. The tenant can pay again." };
  return (
    <section role="alert" aria-label="Unconfirmed payments" style={{ background: C.surface, border: `1px solid ${C.red}55`, borderRadius: 12, padding: "16px 18px", marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, fontWeight: 600, color: C.red, margin: "0 0 4px" }}>{rows.length === 1 ? "1 rent payment is unconfirmed" : `${rows.length} rent payments are unconfirmed`}</h2>
      <p style={{ fontSize: 13, color: C.textSub, lineHeight: 1.6, margin: "0 0 12px" }}>Modus doesn't know yet whether the bank was debited. Online payment is paused for the home until this is settled, so nobody is charged twice.</p>
      {rows.map((r) => {
        const s = said[r.token] || {};
        return (
          <div key={r.token} style={{ borderTop: `1px solid ${C.border}`, padding: "12px 0" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Unit {r.unit_number} · {usd(r.amount_cents)}</div>
                <div style={{ fontSize: 13, color: C.textSub }}>{r.tenant_name} · sent {when(r.started_at)}</div>
              </div>
              {!DONE[s.state] && <button disabled={busy === r.token} onClick={() => act(r.token, "check")} style={{ ...btn, background: C.primary, color: C.onPrimary, border: "none" }}>{busy === r.token ? "Checking…" : "Check with Stripe"}</button>}
            </div>
            <div role="status" style={{ fontSize: 13, lineHeight: 1.6, color: s.error ? C.red : C.text }}>
              {s.error || DONE[s.state] || (s.state === "unresolved" ? `Still not certain: ${s.reason}. Modus checks again every morning.` : "")}
            </div>
            {s.state === "unresolved" && s.can_release && (
              <div style={{ marginTop: 8 }}>
                <label style={{ display: "block", fontSize: 13, color: C.textSub, marginBottom: 6 }}>
                  Release it only if you looked in the Stripe Dashboard and there is no payment. Why is it safe?
                  <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={{ display: "block", width: "100%", minHeight: 44, marginTop: 6, padding: "0 12px", fontSize: 16, borderRadius: 8, border: `1px solid ${C.borderStrong}`, background: C.raised, color: C.text, fontFamily: "inherit" }}/>
                </label>
                <button disabled={busy === r.token || reason.trim().length < 10} onClick={() => act(r.token, "release")} style={{ ...btn, background: "transparent", color: C.red, border: `1px solid ${C.red}`, opacity: reason.trim().length < 10 ? 0.5 : 1 }}>Release and allow paying again</button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
