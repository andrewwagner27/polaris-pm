import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { functionErrorMessage } from "./lib/functionError";
import { payoutSummary } from "./lib/payoutSummary";

const C = { text: "#F5F2EB", sub: "#B7BBC4", gold: "#C9A968", border: "#303640", warn: "#F0A430" };
const usd = (cents) => `$${((cents || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

// Read-only view of the Stripe account that receives rent: what is waiting, which bank it goes to, what is blocking it.
export default function PayoutStatus({ landlordId }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);

  async function ask(action) {
    const { data, error: failed } = await supabase.functions.invoke("stripe-connect-verify", { body: { landlord_id: landlordId, action } });
    if (failed || data?.error) throw new Error(failed ? await functionErrorMessage(failed) : data.error);
    return data;
  }
  useEffect(() => {
    if (!landlordId) return undefined;
    let live = true;
    ask("payout_status").then((d) => { if (live) setStatus(d); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [landlordId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function open() {
    setOpening(true); setError("");
    try { window.location.href = (await ask("payout_link")).url; } catch (e) { setError(e.message); setOpening(false); }
  }

  const summary = status && payoutSummary(status);
  return (
    <section aria-label="Payout status" style={{ marginTop: 16, padding: 16, border: `1px solid ${C.border}`, borderRadius: 10, color: C.sub, fontSize: 13, lineHeight: 1.6 }}>
      <strong style={{ color: C.text, fontSize: 14 }}>Payouts to your bank</strong>
      {!status && !error && <p role="status">Checking with Stripe…</p>}
      {error && <p role="alert" style={{ color: C.warn }}>Couldn’t check payouts: {error}</p>}
      {summary && <>
        <p style={{ color: summary.ok ? C.sub : C.warn, margin: "8px 0" }}>{summary.message}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 28px", fontVariantNumeric: "tabular-nums" }}>
          <span>Ready to pay out: <b style={{ color: C.text, fontWeight: 600 }}>{usd(status.available_cents)}</b></span>
          <span>Still clearing: <b style={{ color: C.text, fontWeight: 600 }}>{usd(status.pending_cents)}</b></span>
          <span>Bank: <b style={{ color: C.text, fontWeight: 600 }}>{status.bank ? `${status.bank.name || "Account"} ···· ${status.bank.last4 || "?"}` : "none"}</b></span>
        </div>
      </>}
      <button type="button" onClick={open} disabled={opening || !landlordId}
        style={{ marginTop: 12, minHeight: 44, padding: "0 16px", background: "transparent", color: C.gold, border: "1px solid #514635", borderRadius: 8, fontWeight: 600, cursor: "pointer" }}>
        {opening ? "Opening Stripe…" : "Open my payout account"}
      </button>
    </section>
  );
}
