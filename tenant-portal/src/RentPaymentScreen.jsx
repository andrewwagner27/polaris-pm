import BankAccountSetup from "./BankAccountSetup";
import { useNavigate } from 'react-router-dom';
import { useState, useEffect, useRef } from "react";
import { stripePromise } from "./lib/stripeClient";
import { Elements } from "@stripe/react-stripe-js";
import { supabase } from "./supabase";
import TenantLayout from "./TenantLayout";
import { Link } from "react-router-dom";
import { useTenant } from "./useTenant";
import { registerPreload } from "./lib/preload";
import { peekPageState, writePageState, pageEpoch } from "./lib/pageState";
import { A3_ENABLED } from "./lib/release";
import { totalPayableCents, dueDateNote } from "./lib/tenantFinancials";
import { todayNY } from "./lib/accounting";
import { useDialog } from "./ui/useDialog";
import { BANK_PAYMENT_TIME } from "./lib/paymentTiming";
import { startingMethodId, addedLabel } from "./lib/savedBanks";
import { openConfirmation, rememberSubmission, forgetSubmission, openSubmission, ask, readAnswer, findOutcome } from "./lib/paymentSubmission";
import { getCachedRentDue, setCachedRentDue, getRentDueVersion, invalidateTenantFinancials } from "./lib/tenantFinancialCache";


const C = {
  bg:       "#F5F3EE",
  surface:  "#FFFFFF",
  raised:   "#F8F7F4",
  border:   "#EAE6DE",
  text:     "#18181B",
  textSub:  "#52525B",
  textMuted:"#6B6B73",
  gold:     "#7A5C12",
  goldBg:   "#FBF6EC",
  goldDim:  "#C9A96E",
  blue:     "#1D4ED8",
  green:    "#15803D",
  red:      "#B91C1C",
  amber:    "#92400E",
};

function Spinner() {
  return <span style={{ width:16,height:16,border:"2px solid rgba(201,169,110,0.3)",borderTopColor:C.gold,borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite" }}/>;
}

const money = (cents) => {
  const n = Number(cents) || 0;
  return `$${(n / 100).toLocaleString("en-US", { minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
};
const clock = (d) => new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const monthOf = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });

function displayBank(pm) {
  const name = pm?.bank_name && pm.bank_name !== "Bank" ? pm.bank_name : "Bank account";
  const last = pm?.last4 && pm.last4 !== "****" ? pm.last4 : null;
  return { name, last };
}

// A PM is trusted for payment only when BOTH real bank name AND real last4 are known.
// Without both identifiers, the user cannot verify which account will be charged —
// confirmation must be blocked.
function isTrustedPm(pm) {
  if (!pm) return false;
  const hasName  = !!(pm.bank_name && pm.bank_name !== "Bank");
  const hasLast4 = !!(pm.last4    && pm.last4    !== "****");
  return hasName && hasLast4;
}

function AutopayUnavailable() {
  return (
    <div style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"16px 20px",marginBottom:16 }}>
      <div style={{ fontSize:14,fontWeight:500,color:C.text,marginBottom:2 }}>Autopay</div>
      <div style={{ fontSize:13,color:C.textSub }}>
        Not available yet — automatic payments aren't available yet for your account. Contact your property manager to learn more.
      </div>
    </div>
  );
}

// Shows one frozen confirmation (openConfirmation): a refresh behind the window can't change what is being approved.
function ConfirmModal({ confirmation, onConfirm, onCancel }) {
  const { method: pm, amountCents, payableCents, repeatOf } = confirmation;
  const { name, last } = displayBank(pm);
  const box = useDialog(onCancel);
  return (
    <div style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:300,display:"flex",alignItems:"center",justifyContent:"center",padding:16 }}
      onClick={onCancel}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Confirm payment" aria-describedby="confirm-note" style={{ background:C.surface,borderRadius:16,boxShadow:"0 8px 32px rgba(24,24,27,0.18)",maxWidth:400,width:"100%",maxHeight:"100%",overflowY:"auto",padding:"24px 24px 20px",outline:"none" }}
        onClick={e=>e.stopPropagation()}>
        <div style={{ fontSize:16,fontWeight:600,color:C.text,marginBottom:4 }}>Confirm payment</div>
        <div style={{ fontSize:13,color:C.textSub,marginBottom:16,lineHeight:1.5 }}>
          Review the details below before submitting.
        </div>
        {repeatOf && (
          <div role="alert" style={{ fontSize:13,color:C.amber,background:`${C.amber}10`,border:`1px solid ${C.amber}30`,borderRadius:9,padding:"12px 14px",marginBottom:14,lineHeight:1.5 }}>
            You already sent {money(amountCents)} on {clock(repeatOf)}. Continue only if you want to send <strong>another</strong> {money(amountCents)}.
          </div>
        )}
        <div style={{ background:C.raised,border:`1px solid ${C.border}`,borderRadius:9,padding:"14px 16px",marginBottom:14 }}>
          <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
            <span style={{ fontSize:13,color:C.textSub }}>Amount</span>
            <span style={{ fontSize:16,fontWeight:600,color:C.text,fontVariantNumeric:"tabular-nums" }}>{money(amountCents)}</span>
          </div>
          {amountCents < payableCents && (
            <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
              <span style={{ fontSize:13,color:C.textSub }}>Left to pay after this</span>
              <span style={{ fontSize:13,color:C.text }}>{money(payableCents - amountCents)}</span>
            </div>
          )}
          <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
            <span style={{ fontSize:13,color:C.textSub }}>From account</span>
            <span style={{ fontSize:13,color:C.text }}>{name}{last ? ` ···· ${last}` : ""}</span>
          </div>
          <div style={{ display:"flex",justifyContent:"space-between" }}>
            <span style={{ fontSize:13,color:C.textSub }}>Method</span>
            <span style={{ fontSize:13,color:C.text }}>ACH bank transfer</span>
          </div>
        </div>
        <div id="confirm-note" style={{ fontSize:13,color:C.textSub,marginBottom:16,lineHeight:1.5 }}>
          Bank payments usually take {BANK_PAYMENT_TIME}. This one can't be cancelled after you confirm.
        </div>
        <div style={{ display:"flex",gap:10 }}>
          <button onClick={onCancel} style={{ flex:1,minHeight:48,padding:"11px",background:"transparent",border:"1px solid #CFC9BD",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Cancel
          </button>
          <button onClick={onConfirm} style={{ flex:1,minHeight:48,padding:"11px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:600,color:"#FFFFFF",cursor:"pointer",fontFamily:"var(--m-font)" }}>
            {repeatOf ? `Send another ${money(amountCents)}` : "Confirm payment"}
          </button>
        </div>
      </div>
    </div>
  );
}

// Why the typed amount can't be paid, or "" when it can. The 50 cents is the payment processor's own lower limit (F-46).
const STRIPE_MINIMUM_CENTS = 50;
function amountProblem(typed, amountCents, payableCents) {
  const left = payableCents - amountCents;
  if (!typed.trim()) return "Enter the amount you want to pay.";
  if (!/^\d+(\.\d{1,2})?$/.test(typed.trim())) return "Enter a valid dollar amount (e.g. 500.00).";
  if (amountCents <= 0) return "Enter an amount greater than $0.";
  if (left < 0) return `Amount cannot exceed ${money(payableCents)}.`;
  if (amountCents < STRIPE_MINIMUM_CENTS) return "Bank payments must be at least $0.50.";
  if (left > 0 && left < STRIPE_MINIMUM_CENTS) return "Pay the full amount, or leave at least $0.50 to pay later.";
  return "";
}

function AmountInput({ amountInput, setAmountInput, amountCents, payableCents }) {
  const problem = amountProblem(amountInput, amountCents, payableCents);
  return (
    <div style={{ marginBottom:14 }}>
      <label htmlFor="pay-amount" style={{ fontSize:13,fontWeight:500,color:C.textSub,display:"block",marginBottom:6 }}>Amount to pay</label>
      <div style={{ position:"relative" }}>
        <span aria-hidden="true" style={{ position:"absolute",left:13,top:"50%",transform:"translateY(-50%)",fontSize:16,color:C.textSub,pointerEvents:"none" }}>$</span>
        <input
          id="pay-amount"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          value={amountInput}
          onChange={e => setAmountInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
          aria-invalid={!!problem}
          aria-describedby="pay-amount-note"
          style={{ width:"100%",minHeight:48,padding:"10px 12px 10px 28px",background:C.raised,border:`1px solid ${problem ? C.red : "#CFC9BD"}`,borderRadius:8,fontSize:16,fontVariantNumeric:"tabular-nums",color:C.text,fontFamily:"var(--m-font)" }}
        />
      </div>
      <div id="pay-amount-note" aria-live="polite" style={{ fontSize:13,lineHeight:1.5,color:problem ? C.red : C.amber,marginTop:problem || amountCents < payableCents ? 5 : 0 }}>
        {problem || (amountCents < payableCents ? `Partial payment — ${money(payableCents - amountCents)} will remain. You, or someone else on your lease, can pay the rest separately.` : "")}
      </div>
    </div>
  );
}

function PayButton({ enabled, problem, cents, onClick }) {
  return (
    <button onClick={onClick} disabled={!enabled}
      style={{ opacity:enabled ? 1 : 0.55,width:"100%",minHeight:50,padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:16,fontWeight:600,color:"#FFFFFF",cursor:enabled ? "pointer" : "default",fontFamily:"var(--m-font)",marginBottom:10 }}>
      {problem ? "Enter an amount to pay" : `Pay ${money(cents)} →`}
    </button>
  );
}

// The tenant's active bank accounts, remembered for the session so the screen opens on them while it checks for changes.
const METHODS = "t.pay.methods";
async function loadMethods(tenantId) {
  const born = pageEpoch();
  const { data, error } = await supabase.from("tenant_payment_methods")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .order("created_at", { ascending: false });
  if (error) return null;
  writePageState(METHODS, data || [], born);
  return data || [];
}
registerPreload("tenant", ({ tenantId }) => loadMethods(tenantId));
const onlyMethodId = startingMethodId;   // one account, or the newest of identical entries

// Shown while nobody can say yet whether a debit was made. Paying again is not offered here on purpose.
function StillConfirming({ amountCents, mine, checking, unreachable, onCheck }) {
  return (
    <div role="alert" style={{ background:`${C.amber}10`,border:`1px solid ${C.amber}30`,borderRadius:9,padding:"16px",fontSize:13,color:C.textSub,lineHeight:1.6 }}>
      <div style={{ fontSize:14,fontWeight:600,color:C.amber,marginBottom:4 }}>
        {mine ? `We're still confirming your ${money(amountCents)} payment` : "A payment for your home is still being confirmed"}
      </div>
      <div>
        {mine ? "It may have gone through, so please don't pay again. " : "Please don't pay again until it is settled. "}
        {unreachable
          ? "We couldn't reach Modus just now. Check your connection, then press the button below."
          : "We keep checking with our payment processor, and your property manager is told if it can't be confirmed."}
      </div>
      <button onClick={onCheck} disabled={checking} style={{ marginTop:12,minHeight:44,width:"100%",background:C.surface,border:`1px solid ${C.border}`,borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:checking?"default":"pointer",fontFamily:"var(--m-font)" }}>
        {checking ? "Checking…" : "Check again"}
      </button>
    </div>
  );
}

function ACHForm({ tenant, user, payableCents, pendingCents, unconfirmed, onAmountChanged }) {

  const navigate = useNavigate();

  // A payment sent from this device whose answer never arrived. Its outcome is settled before anything else is offered.
  const [step,             setStep]             = useState(() => (openSubmission(tenant?.id) ? "checking" : "idle"));
  const [error,            setError]            = useState("");
  const [newBankName,      setNewBankName]      = useState("");
  const [newLast4,         setNewLast4]         = useState("");
  // All active saved PMs; selectedMethodId is the one the user picks.
  const [savedMethods,     setSavedMethods]     = useState(() => peekPageState(METHODS) || []);
  const [selectedMethodId, setSelectedMethodId] = useState(() => onlyMethodId(savedMethods));
  const [loadingMethod,    setLoadingMethod]    = useState(() => !peekPageState(METHODS));
  const [methodsFailed,    setMethodsFailed]    = useState(false);   // the lookup failed: not the same as having no bank
  const [lookup,           setLookup]           = useState(0);       // raised by "Try again"
  // Set once the tenant starts choosing another bank, so a late answer doesn't undo what they are doing.
  const choosingRef = useRef(false);
  const [confirmation,     setConfirmation]     = useState(null);   // openConfirmation(): what the tenant is approving
  const [unreachable,      setUnreachable]      = useState(false);
  const [amountInput,      setAmountInput]      = useState((payableCents / 100).toFixed(2));
  const [submittedAmountCents, setSubmittedAmountCents] = useState(0);
  const [amountEdited,     setAmountEdited]     = useState(false);
  const [seenPayable,      setSeenPayable]      = useState(payableCents);
  const submittingRef = useRef(false);

  // Strict whole-string validator: digits, optional decimal point, 1-2 decimal digits.
  // Rejects scientific notation (1e3), mixed chars (12abc), and extra decimals (1.234).
  const DOLLARS_RE   = /^\d+(\.\d{1,2})?$/;
  const trimmed      = amountInput.trim();
  const parsedAmount = DOLLARS_RE.test(trimmed) ? parseFloat(trimmed) : NaN;
  const amountCents  = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.round(parsedAmount * 100) : 0;
  const amountIssue  = amountProblem(amountInput, amountCents, payableCents);
  const amountValid  = !amountIssue && payableCents > 0;
  const typeAmount   = (v) => { setAmountEdited(true); setAmountInput(v); };

  // The balance moved (a refresh, a roommate's payment, a new charge). Keep an amount the tenant typed while it still
  // fits. An open confirmation was for the old balance, so it closes and has to be made again.
  if (payableCents !== seenPayable) {
    setSeenPayable(payableCents);
    if (!(amountEdited && amountValid)) { setAmountEdited(false); setAmountInput((payableCents / 100).toFixed(2)); }
    if (confirmation) {
      setConfirmation(null);
      setError(`The amount due changed to ${money(payableCents)} while you were reviewing. Nothing was sent. Please check the amount and confirm again.`);
    }
  }

  useEffect(() => {
    async function checkSaved() {
      if (!tenant?.id) { setLoadingMethod(false); return; }
      const methods = await loadMethods(tenant.id);
      setLoadingMethod(false);
      setMethodsFailed(!methods);
      if (!methods || choosingRef.current) return;
      setSavedMethods(methods);
      // Auto-select only when there is exactly one method so the user never has to pick.
      // With two or more methods the user must make an explicit choice.
      setSelectedMethodId(prev => (methods.some(m => m.stripe_payment_method_id === prev) ? prev : onlyMethodId(methods)));
    }
    checkSaved();
  }, [tenant?.id, lookup]);

  // Works out what happened to a payment whose answer was lost. Only reads; never sends the payment again.
  async function settleOpen() {
    const open = openSubmission(tenant?.id);
    if (!open) { setStep("idle"); onAmountChanged(); return; }
    setStep("checking"); setError("");
    const found = await findOutcome(supabase, tenant.id, open.reference);
    if (found.state === "submitted" || found.state === "not_submitted") {
      forgetSubmission(tenant.id);
      invalidateTenantFinancials(tenant.id);
      if (found.state === "submitted") { setSubmittedAmountCents(found.amountCents || open.amountCents); setStep("success"); return; }
      setError("Your payment didn't go through and nothing was charged. Please try again.");
      setStep("idle");
    } else {
      setSubmittedAmountCents(open.amountCents);
      setUnreachable(found.state === "unreachable");
      setStep("unconfirmed");
    }
    onAmountChanged();
  }
  const settleRef = useRef(settleOpen);
  useEffect(() => { settleRef.current = settleOpen; });
  useEffect(() => { if (openSubmission(tenant?.id)) settleRef.current(); }, [tenant?.id]);
  useEffect(() => {
    if (step !== "unconfirmed") return;
    const back = () => settleRef.current();
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [step]);

  function review(method, extra) {
    setError("");
    setConfirmation(openConfirmation({ method, amountCents, payableCents, ...extra }));
  }

  function handleBankLinked(method) {
    choosingRef.current = true;
    const pmId = method.stripe_payment_method_id;
    setNewBankName(method.bank_name);
    setNewLast4(method.last4);
    setSavedMethods(prev => [method, ...prev.filter(m => m.stripe_payment_method_id !== pmId)]);
    writePageState(METHODS, [method, ...(peekPageState(METHODS) || []).filter(m => m.stripe_payment_method_id !== pmId)]);
    setSelectedMethodId(pmId);
    setStep("linked");
  }

  async function payNow() {
    // Prevent double-submit: a second click before the first resolves is a no-op.
    if (submittingRef.current || !confirmation) return;
    submittingRef.current = true;

    const confirmed = confirmation, { amountCents } = confirmed, pm = confirmed.method;
    setConfirmation(null);
    setStep("paying"); setError("");
    const again = savedMethods.length > 0 ? "idle" : "linked";

    // Only an account that is still one of the tenant's active saved ones may be debited.
    if (!savedMethods.some(m => m.stripe_payment_method_id === pm.stripe_payment_method_id)) {
      setError("No bank account selected. Please select an account before paying.");
      setStep(again);
      submittingRef.current = false;
      return;
    }

    if (!isTrustedPm(pm)) {
      setError("Cannot process payment: account details could not be verified. Re-link your bank account or contact support.");
      setStep(again);
      submittingRef.current = false;
      return;
    }

    try {
      rememberSubmission(tenant.id, confirmed);   // before sending: survives a dropped connection, a reload or a closed tab
      const answer = readAnswer(await ask(supabase, {
        tenant_id:         tenant.id,
        unit_id:           tenant.unit_id,
        amount_cents:      amountCents,
        purpose:           "rent",
        payment_method_id: pm.stripe_payment_method_id,
        customer_id:       pm.stripe_customer_id,
        submission_id:          confirmed.reference,
        expected_payable_cents: confirmed.payableCents,
        ...(confirmed.repeatOf ? { confirm_repeat: true } : {}),
      }));

      if (answer.kind === "lost" || answer.kind === "unconfirmed") { await settleOpen(); return; }
      forgetSubmission(tenant.id);
      if (answer.kind === "submitted") {
        invalidateTenantFinancials(tenant.id);
        setSubmittedAmountCents(answer.amountCents || amountCents);
        setStep("success");
        onAmountChanged();
        return;
      }
      setStep(again);
      if (answer.kind === "repeat") { setConfirmation(openConfirmation({ ...confirmed, repeatOf: answer.earlierAt })); return; }
      setError(answer.message || "Nothing was charged. Please try again.");
      if (answer.kind === "balance_changed") invalidateTenantFinancials(tenant.id);
      onAmountChanged();
    } finally {
      submittingRef.current = false;
    }
  }

  if (loadingMethod) return (
    <div style={{ textAlign:"center",padding:"40px 0",color:C.textSub,fontSize:13 }}>Loading…</div>
  );

  if (step === "checking" || step === "unconfirmed" || (unconfirmed && ["idle", "linked"].includes(step))) {
    const open = openSubmission(tenant?.id);
    return <StillConfirming amountCents={open?.amountCents || unconfirmed?.amount_cents || submittedAmountCents} mine={!!open || unconfirmed?.mine !== false}
      checking={step === "checking"} unreachable={step === "unconfirmed" && unreachable} onCheck={settleOpen}/>;
  }

  if (step === "success") return (
    <div style={{ textAlign:"center",padding:"32px 0" }}>
      <div style={{ width:64,height:64,borderRadius:"50%",background:`${C.green}18`,border:`1px solid ${C.green}33`,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 18px",fontSize:26,color:C.green }}>✓</div>
      <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-title)",fontWeight:600,color:C.text,marginBottom:6 }}>Payment submitted</div>
      <div style={{ fontSize:13,color:C.textSub,marginBottom:6 }}>{money(submittedAmountCents)} via ACH bank transfer</div>
      <div style={{ fontSize:12,color:C.textMuted,marginBottom:28 }}>Your payment is processing. Your balance updates after Stripe confirms settlement.</div>
      <button onClick={()=>navigate("/home")} style={{ padding:"11px 28px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:13,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
        ← Back to home
      </button>
    </div>
  );

  // Connecting a bank is not offered here: the tenant may already have one, and would link it twice (F-08).
  if (methodsFailed && !savedMethods.length && step === "idle") return (
    <div role="alert" style={{ textAlign:"center",padding:"20px 8px" }}>
      <div style={{ fontSize:15,fontWeight:600,color:C.text,marginBottom:6 }}>We couldn't load your bank account</div>
      <div style={{ fontSize:14,color:C.textSub,lineHeight:1.6,marginBottom:16 }}>If you linked one, it is still saved. Nothing was charged.</div>
      <button onClick={() => { setLoadingMethod(true); setLookup(n => n + 1); }} style={{ minHeight:44,padding:"0 24px",background:C.surface,border:`1px solid ${C.border}`,borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:"pointer",fontFamily:"var(--m-font)" }}>Try again</button>
    </div>
  );

  // Determine which PM to use in the confirmation modal.
  const confirmPm = savedMethods.find(m => m.stripe_payment_method_id === selectedMethodId)
    || (step === "linked" ? { bank_name: newBankName, last4: newLast4 } : null);

  // A pending ACH payment is in-flight — the bank cannot be changed retroactively.
  if (pendingCents > 0 && payableCents === 0 && step === "idle") return (
    <div>
      <div style={{ background:`${C.amber}10`,border:`1px solid ${C.amber}30`,borderRadius:9,padding:"14px 16px",marginBottom:12,fontSize:13,color:C.amber,lineHeight:1.6 }}>
        <div style={{ fontWeight:600,marginBottom:4 }}>ACH payment in progress</div>
        <div style={{ color:C.textSub }}>
          Your {money(pendingCents)} payment is being processed by your bank. That usually takes {BANK_PAYMENT_TIME}.
          If this was sent to the wrong bank account, contact your property manager — ACH payments cannot be recalled after submission.
        </div>
      </div>
    </div>
  );

  return (
    <div>
      {confirmation && (
        <ConfirmModal
          confirmation={confirmation}
          onConfirm={payNow}
          onCancel={()=>setConfirmation(null)}
        />
      )}
      {/* The second tap of a double tap must not land on whatever is behind the closed window. */}
      {step === "paying" && <div aria-hidden="true" style={{ position:"fixed",inset:0,zIndex:300 }}/>}

      {error&&(
        <div role="alert" style={{ background:"rgba(224,85,85,0.1)",border:`1px solid rgba(224,85,85,0.2)`,borderRadius:8,padding:"10px 14px",marginBottom:16,fontSize:13,color:C.red }}>{error}</div>
      )}

      {/* Multiple saved methods — require explicit selection */}
      {savedMethods.length > 1 && step !== "paying" && (()=>{
        const selectedPm   = savedMethods.find(m => m.stripe_payment_method_id === selectedMethodId);
        const pmTrusted    = isTrustedPm(selectedPm);
        const payEnabled   = !!(selectedMethodId && amountValid && pmTrusted);
        return (
        <>
          <div style={{ fontSize:13,fontWeight:500,color:C.textSub,marginBottom:10 }}>
            Select a bank account to pay with:
          </div>
          {savedMethods.map(pm => {
            const { name, last } = displayBank(pm);
            const isSelected = pm.stripe_payment_method_id === selectedMethodId;
            return (
              <button
                key={pm.stripe_payment_method_id}
                onClick={()=>setSelectedMethodId(pm.stripe_payment_method_id)}
                style={{ width:"100%",display:"flex",alignItems:"center",gap:12,background:isSelected ? `${C.green}08` : C.raised,border:`1px solid ${isSelected ? C.green : C.border}`,borderRadius:9,padding:"12px 14px",marginBottom:8,cursor:"pointer",textAlign:"left",fontFamily:"var(--m-font)" }}
                aria-pressed={isSelected}
              >
                <div style={{ width:36,height:36,borderRadius:8,background:`${C.blue}18`,border:`1px solid ${C.blue}33`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,flexShrink:0 }}>🏦</div>
                <div style={{ flex:1,minWidth:0 }}>
                  <div style={{ fontSize:13,fontWeight:500,color:C.text }}>{name}</div>
                  <div style={{ fontSize:12,color:C.textSub }}>{last ? `Account ending ···· ${last}` : "Account details not available"}{addedLabel(pm, savedMethods) && ` · ${addedLabel(pm, savedMethods)}`}</div>
                </div>
                {isSelected && (
                  <span style={{ fontSize:12,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Selected</span>
                )}
              </button>
            );
          })}
          {selectedMethodId && !pmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              The account details for this bank account couldn't be verified. Remove it and re-link to pay, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={typeAmount} amountCents={amountCents} payableCents={payableCents} />
          <PayButton enabled={payEnabled} problem={amountIssue} cents={amountCents} onClick={()=>review(confirmPm)}/>
          {!selectedMethodId && <div role="status" style={{ fontSize:13,color:C.textSub,textAlign:"center" }}>Choose a bank account above to continue.</div>}
        </>
        );
      })()}

      {/* Single saved method */}
      {savedMethods.length === 1 && step !== "paying" && (()=>{
        const pm1       = savedMethods[0];
        const { name, last } = displayBank(pm1);
        const pmTrusted = isTrustedPm(pm1);
        const payEnabled = !!(amountValid && pmTrusted);
        return (
        <>
          <div style={{ background:C.raised,border:`1px solid ${C.border}`,borderRadius:9,padding:"14px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:12 }}>
            <div style={{ width:38,height:38,borderRadius:8,background:`${C.green}18`,border:`1px solid ${C.green}33`,display:"flex",alignItems:"center",justifyContent:"center",color:C.green,fontSize:16 }}>🏦</div>
            <div style={{ flex:1,minWidth:0 }}>
              <div style={{ fontSize:13,fontWeight:500,color:C.text }}>{name}</div>
              <div style={{ fontSize:12,color:C.textSub }}>{last ? `Account ending ···· ${last}` : "Account details not available"}</div>
            </div>
            <span style={{ fontSize:12,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Linked</span>
          </div>
          {!pmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              The account details for this bank account couldn't be verified. Remove it and re-link to pay, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={typeAmount} amountCents={amountCents} payableCents={payableCents} />
          <PayButton enabled={payEnabled} problem={amountIssue} cents={amountCents} onClick={()=>review(confirmPm)}/>
          <button onClick={()=>{ choosingRef.current = true; setSavedMethods([]); setSelectedMethodId(null); setStep("idle"); }} style={{ width:"100%",minHeight:44,padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:13,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Use a different bank account
          </button>
        </>
        );
      })()}

      {/* Newly-linked method (not yet reflected in savedMethods from DB) */}
      {savedMethods.length === 0 && step === "linked" && (()=>{
        const newPmTrusted = isTrustedPm({ bank_name: newBankName, last4: newLast4 });
        const payEnabled   = !!(amountValid && newPmTrusted);
        return (
        <>
          <div style={{ background:C.raised,border:`1px solid ${C.border}`,borderRadius:9,padding:"14px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:12 }}>
            <div style={{ width:38,height:38,borderRadius:8,background:`${C.green}18`,border:`1px solid ${C.green}33`,display:"flex",alignItems:"center",justifyContent:"center",color:C.green,fontSize:16 }}>🏦</div>
            <div style={{ flex:1,minWidth:0 }}>
              <div style={{ fontSize:13,fontWeight:500,color:C.text }}>{newBankName || "Bank account"}</div>
              <div style={{ fontSize:12,color:C.textSub }}>{newLast4 && newLast4 !== "****" ? `Account ending ···· ${newLast4}` : "Account details not available"}</div>
            </div>
            <span style={{ fontSize:12,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Linked</span>
          </div>
          {!newPmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              Your bank account was linked but we couldn't retrieve the account details. Try linking again, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={typeAmount} amountCents={amountCents} payableCents={payableCents} />
          <PayButton enabled={payEnabled} problem={amountIssue} cents={amountCents} onClick={()=>review(confirmPm)}/>
          <button onClick={()=>{ setStep("idle"); }} style={{ width:"100%",minHeight:44,padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:13,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Use a different bank account
          </button>
        </>
        );
      })()}

      {/* After the Pay button: with a bank saved, paying comes first. */}
      {step !== "paying" && (<div style={{ marginTop:savedMethods.length ? 14 : 0 }}>
        <BankAccountSetup key={tenant.id} tenantId={tenant.id} name={tenant.name} email={user.email}
          onLinked={handleBankLinked} buttonLabel={savedMethods.length ? "Add another bank account" : "Connect bank account"}/>
      </div>)}

      {step === "paying" && (
        <div style={{ textAlign:"center",padding:"32px 0",color:C.textSub,fontSize:13,display:"flex",flexDirection:"column",alignItems:"center",gap:12 }}>
          <Spinner/><div>Submitting payment…</div>
        </div>
      )}

      <div style={{ fontSize:12,color:C.textMuted,textAlign:"center",marginTop:16 }}>
        ACH payments are free · Secured by Stripe · PCI DSS compliant
      </div>
    </div>
  );
}

export default function RentPaymentScreen() {
  const { tenant, user } = useTenant();
  const [read, setDue] = useState(null);
  const [unconfirmed, setUnconfirmed] = useState(null);   // a payment for this home whose outcome isn't known yet
  const due = read ?? (tenant?.id ? getCachedRentDue(tenant.id) : null);   // last known amount until the check answers

  async function loadDue(background = false) {
    if (!background) {
      const cached = tenant?.id ? getCachedRentDue(tenant.id) : null;
      if (cached) setDue(cached);
      else setDue(null);
    }
    const version = getRentDueVersion();
    const [{ data, error }, open] = await Promise.all([
      A3_ENABLED ? supabase.rpc("a3_pay_rent_due", { p_tenant: tenant.id }) : supabase.rpc("a2_pay_rent_due", { p_tenant: tenant.id }),
      supabase.rpc("my_unconfirmed_payment", { p_tenant: tenant.id }),
    ]);
    if (!open?.error) setUnconfirmed(open?.data || null);   // a failed read keeps what is known; the server refuses a second debit anyway
    const resolved = error || !data ? { ledger_active: false, unavailable: true } : data;
    if (!error && data && tenant?.id) setCachedRentDue(tenant.id, data, version);
    setDue(resolved);
  }

  useEffect(() => {
    if (!tenant?.id) return;
    const cached = getCachedRentDue(tenant.id);
    if (cached) {
      setDue(cached);
      loadDue(true);
    } else {
      loadDue();
    }
  }, [tenant?.id]);

  const payableCents = totalPayableCents(due);
  const pendingCents = Number(due?.pending_cents) || 0;
  const creditApplied = Number(due?.credit_applied_cents) || 0;
  const creditWaiting = Number(due?.credit_waiting_cents) || 0;
  const pastDueCents = Math.max(0, (Number(due?.past_due_cents) || 0) - pendingCents);   // a payment on its way covers the oldest rent first
  const rentLines = due?.rent_lines || [];
  const firstDue = rentLines.map((l) => l.due_date).filter(Boolean).sort()[0];
  const dueLabel = firstDue ? `Due ${new Date(`${firstDue}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Due now";
  // Late fees and other charges this payment covers. Until the database reports them, they are listed as not included.
  const otherCharges = due?.other_charges || [];
  const notIncluded = due?.other_charges ? [] : due?.other_lines || [];

  return (
    <TenantLayout tenantName={tenant?.name}>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @media(max-width:767px){.pay-wrap{padding:16px 14px 24px!important;}}
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
        body{background:${C.bg};}
      `}</style>

      <div className="pay-wrap" style={{ background:C.bg,minHeight:"100%",color:C.text,fontFamily:"var(--m-font)",padding:"32px 24px 64px",maxWidth:720,margin:"0 auto" }}>

        <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-title)",fontWeight:600,color:C.text,marginBottom:4 }}>Pay rent</div>
        <div style={{ fontSize:14,color:C.textSub,marginBottom:24 }}>
          {dueDateNote(due, todayNY())?.text || new Date().toLocaleDateString("en-US",{month:"long",year:"numeric"})}
        </div>

        {due && (!due.ledger_active || due.online_available === false) && (
          <div role="status" style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"20px 22px",marginBottom:14 }}>
            <div style={{ fontSize:16,fontWeight:600,color:C.text,marginBottom:6 }}>
              {due.unavailable ? "Payment availability couldn't be verified" : "Online payment isn't available yet"}
            </div>
            <div style={{ fontSize:14,color:C.textSub,lineHeight:1.6 }}>
              {due.unavailable
                ? "Refresh this page or confirm payment instructions with management before sending a payment."
                : "Pay rent as described in your lease. If you need payment instructions, message management."}
            </div>
            <div style={{ fontSize:13,color:C.textMuted,marginTop:12 }}>Unit {tenant?.unit||"—"} · {tenant?.property||"—"}</div>
          </div>
        )}

        {due?.ledger_active && due.online_available !== false && (
        <div style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"20px 22px",marginBottom:14 }}>
          <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between" }}>
            <div>
              <div style={{ fontSize:12,fontWeight:600,color:C.textSub,marginBottom:8 }}>Amount due</div>
              <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-stat)", fontVariantNumeric:"tabular-nums",fontWeight:600,color:C.gold,lineHeight:1 }}>
                {due?.ledger_active ? money(payableCents) : "—"}
              </div>
              {due?.ledger_active && payableCents===0 && (
                <div style={{ fontSize:12,color:pendingCents>0 ? C.amber : C.green,marginTop:6 }}>
                  {pendingCents>0
                    ? `Your ${money(pendingCents)} ACH payment is processing — nothing more to pay right now.`
                    : "Nothing to pay right now."}
                </div>
              )}
              <div style={{ fontSize:12,color:C.textSub,marginTop:6 }}>
                Unit {tenant?.unit||"—"} · {tenant?.property||"—"}
              </div>
            </div>
            {payableCents>0&&<span style={{ fontSize:12,fontWeight:600,padding:"4px 10px",background:pastDueCents>0?"rgba(220,38,38,0.1)":"rgba(240,164,48,0.13)",color:pastDueCents>0?C.red:C.amber,borderRadius:20 }}>{pastDueCents>0?"Past due":dueLabel}</span>}
          </div>
          {due?.ledger_active && (rentLines.length>0 || pendingCents>0 || creditApplied>0 || creditWaiting>0 || otherCharges.length>0 || notIncluded.length>0) && (
            <div style={{ marginTop:16,paddingTop:14,borderTop:`1px solid ${C.border}`,fontSize:12,color:C.textSub,lineHeight:1.7 }}>
              {rentLines.map(l=>(
                <div key={l.charge_id} style={{ display:"flex",justifyContent:"space-between",gap:12 }}>
                  <span>{monthOf(l.due_date)} rent{l.past_due?" (past due)":""}{l.open_cents<l.amount_cents?` · ${money(l.amount_cents)} less ${money(l.amount_cents-l.open_cents)} already applied`:""}</span>
                  <span style={{ color:C.text }}>{money(l.open_cents)}</span>
                </div>
              ))}
              {otherCharges.map(l=>(
                <div key={l.charge_id} style={{ display:"flex",justifyContent:"space-between",gap:12 }}>
                  <span>{l.category}{l.memo && l.category!=="Late Fee"?` · ${l.memo}`:""}{l.past_due?" (past due)":""}</span>
                  <span style={{ color:C.text }}>{money(l.open_cents)}</span>
                </div>
              ))}
              {pendingCents>0&&payableCents>0&&(
                <div style={{ display:"flex",justifyContent:"space-between",gap:12 }}><span>Payment still processing</span><span style={{ color:C.text }}>−{money(pendingCents)}</span></div>
              )}
              {creditApplied>0&&<div style={{ color:C.green }}>Includes a {money(creditApplied)} rental credit against this month's rent.</div>}
              {creditWaiting>0&&<div style={{ color:C.green }}>A {money(creditWaiting)} credit on your account will apply to your next rent charge.</div>}
              {notIncluded.length>0&&(
                <div style={{ marginTop:8 }}>
                  <div style={{ fontWeight:600,color:C.text }}>Not included in this payment</div>
                  {notIncluded.map(l=>(
                    <div key={l.category} style={{ display:"flex",justifyContent:"space-between",gap:12 }}><span>{l.category}{l.past_due?" (past due)":""}</span><span style={{ color:C.text }}>{money(l.open_cents)}</span></div>
                  ))}
                  <div style={{ color:C.textMuted,fontSize:12 }}>Please pay these to your property manager.</div>
                </div>
              )}
            </div>
          )}
        </div>
        )}

        {due?.ledger_active && due.online_available !== false && <AutopayUnavailable/>}

        {(!due || (due.ledger_active && due.online_available !== false)) && (
        <div style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"20px 22px" }}>
          {!due ? (
            <div style={{ textAlign:"center",padding:"20px 0",color:C.textSub,fontSize:13 }}>Loading…</div>
          ) : due.online_available === false ? (
            <div role="status" style={{ textAlign:"center",padding:"24px 8px",fontSize:13,lineHeight:1.6 }}>
              <div style={{ fontWeight:600,color:C.text,marginBottom:6 }}>Online payment isn't set up for your property yet</div>
              <div style={{ color:C.textSub }}>Your property manager is still finishing setup with our payment processor. Until then, please pay your rent to your property manager directly. Nothing has been charged.</div>
            </div>
          ) : !stripePromise ? (
            <div role="status" style={{ fontSize:13,color:C.textSub }}>Online payments are unavailable in this environment. Please contact your property manager.</div>
          ) : (
            <Elements stripe={stripePromise}>
              <ACHForm tenant={tenant} user={user} payableCents={payableCents} pendingCents={pendingCents} unconfirmed={unconfirmed} onAmountChanged={() => loadDue(true)}/>
            </Elements>
          )}
        </div>
        )}

        {due?.ledger_active && due.online_available !== false && (
          <div style={{ marginTop:12,textAlign:"center" }}>
            <Link to="/wallet" style={{ display:"inline-flex",alignItems:"center",minHeight:44,fontSize:13,color:C.gold,textDecoration:"none" }}>
              Manage saved bank accounts →
            </Link>
          </div>
        )}
      </div>
    </TenantLayout>
  );
}
