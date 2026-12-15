import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useStripe } from "@stripe/react-stripe-js";
import { supabase } from "./supabase";
import { checkBankSetup, collectBankSetup, confirmBankSetup } from "./lib/bankLink";

const PANEL = { display: "grid", gap: 10, padding: 14, border: "1px solid #EAE6DE", borderRadius: 10, background: "#F8F7F4", color: "#18181B", fontSize: 13 };
const BUTTON = { minHeight: 44, padding: "8px 14px", border: "1px solid #7A5C12", borderRadius: 8, background: "#fff", color: "#62480E", fontWeight: 600 };

export default function BankAccountSetup({ tenantId, name, email, onLinked, onPendingChange, buttonLabel = "Connect bank account" }) {
  const stripe = useStripe();
  const [result, setResult] = useState({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(Boolean(tenantId));
  const [message, setMessage] = useState("");
  const running = useRef(false);
  const generation = useRef(0);

  function show(next) {
    if (["error", "failed", "cancelled"].includes(next.status)) {
      setMessage(next.message || "No bank account was linked. You can try again whenever you're ready.");
      if (next.status === "error" && next.retryable) setResult({ ...next, status: "check_again" });
      if (next.status === "failed") {
        setResult({ status: "idle" });
        onPendingChange?.(false);
      }
      return;
    }
    setMessage(next.message || "");
    setResult(next.status === "linked" ? { status: "idle" } : next);
    onPendingChange?.(next.status === "pending" || next.status === "processing");
    if (next.status === "linked") onLinked(next.method);
  }

  const refresh = useEffectEvent(async () => {
    if (running.current || result.status === "authorize") return;
    const request = ++generation.current;
    try {
      const current = await checkBankSetup(supabase, tenantId);
      if (generation.current === request && current.status !== "error") show(current);
      if (generation.current === request && current.retryable) show({ ...current, status: "check_again" });
    } catch {
      // The explicit Check verification action shows an error if refreshing fails.
    } finally {
      if (generation.current === request) setChecking(false);
    }
  });

  useEffect(() => {
    if (!tenantId) return;
    const onFocus = () => { void refresh(); };
    const initialCheck = window.setTimeout(onFocus, 0);
    window.addEventListener("focus", onFocus);
    return () => {
      // This counter invalidates outstanding requests on unmount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.clearTimeout(initialCheck);
      window.removeEventListener("focus", onFocus);
    };
  }, [tenantId]);

  async function run(operation) {
    if (running.current) return;
    running.current = true;
    const request = ++generation.current;
    setBusy(true);
    setMessage("");
    try {
      const next = await operation();
      if (request === generation.current) show(next);
    } catch {
      if (request === generation.current) setMessage("Bank setup is temporarily unavailable. Please try again.");
    } finally {
      running.current = false;
      if (request === generation.current) setBusy(false);
    }
  }

  const pending = result.status === "pending" || result.status === "processing";
  const authorize = result.status === "authorize";
  return (
    <section aria-label="Bank account setup" style={PANEL}>
      {message && <p role="alert" style={{ color: "#991B1B" }}>{message}</p>}
      {checking ? <p role="status">Checking bank setup…</p> : result.status === "check_again" ? (
        <button type="button" style={BUTTON} disabled={busy} onClick={() => run(() => checkBankSetup(supabase, tenantId, result.intentId))}>
          {busy ? "Checking…" : "Check verification status"}
        </button>
      ) : pending ? (
        <>
          <strong role="status">Bank verification pending</strong>
          <p>{result.verificationUrl
            ? "Stripe’s small test deposit usually arrives in 1–2 business days. Check your bank statement, then finish verification with Stripe."
            : "Stripe is checking this account. Come back later or check its status below."}</p>
          {result.verificationUrl && <a href={result.verificationUrl} target="_blank" rel="noopener noreferrer" style={BUTTON}>Finish verification with Stripe</a>}
          <button type="button" style={BUTTON} disabled={busy} onClick={() => run(() => checkBankSetup(supabase, tenantId))}>
            {busy ? "Checking…" : "Check verification status"}
          </button>
        </>
      ) : authorize ? (
        <>
          <strong>Authorize ACH payments{result.last4 ? " from account ending " + result.last4 : ""}</strong>
          <p>By selecting Authorize bank account, you authorize the property owner and Stripe to debit this account for rent payments you authorize in Modus. Linking alone does not submit a rent payment. You can revoke this authorization by removing the account in Wallet or contacting your property manager.</p>
          <button type="button" style={BUTTON} disabled={busy || !stripe}
            onClick={() => run(() => confirmBankSetup({ stripe, supabase, tenantId, ...result }))}>
            {busy ? "Confirming…" : "Authorize bank account"}
          </button>
          <button type="button" disabled={busy} onClick={() => setResult({ status: "idle" })}>Use a different account</button>
        </>
      ) : (
        <>
          <button type="button" style={BUTTON} disabled={busy || !stripe || !tenantId}
            onClick={() => run(() => collectBankSetup({ stripe, supabase, tenantId, name, email }))}>
            {busy ? "Opening Stripe…" : buttonLabel}
          </button>
          <p>Can’t sign in to your bank? Choose <strong>Enter bank details manually</strong> in Stripe. You can verify the account using a small test deposit.</p>
        </>
      )}
    </section>
  );
}
