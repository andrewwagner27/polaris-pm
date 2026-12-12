import { useNavigate } from 'react-router-dom';
import { useState, useEffect, useRef } from "react";
import { stripePromise } from "./lib/stripeClient";
import { Elements, useStripe } from "@stripe/react-stripe-js";
import { supabase } from "./supabase";
import TenantLayout from "./TenantLayout";
import { Link } from "react-router-dom";
import { useTenant } from "./useTenant";
import { registerPreload } from "./lib/preload";
import { peekPageState, writePageState, pageEpoch } from "./lib/pageState";
import { A3_ENABLED } from "./lib/release";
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

function ConfirmModal({ pm, amountCents, onConfirm, onCancel }) {
  const { name, last } = displayBank(pm);
  return (
    <div role="dialog" aria-modal="true" aria-label="Confirm payment"
      style={{ position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:300,display:"flex",alignItems:"center",justifyContent:"center",padding:16 }}
      onClick={onCancel}>
      <div style={{ background:C.surface,borderRadius:16,boxShadow:"0 8px 32px rgba(24,24,27,0.18)",maxWidth:380,width:"100%",padding:"24px 24px 20px" }}
        onClick={e=>e.stopPropagation()}>
        <div style={{ fontSize:16,fontWeight:600,color:C.text,marginBottom:4 }}>Confirm payment</div>
        <div style={{ fontSize:13,color:C.textSub,marginBottom:16,lineHeight:1.5 }}>
          Review the details below before submitting.
        </div>
        <div style={{ background:C.raised,border:`1px solid ${C.border}`,borderRadius:9,padding:"14px 16px",marginBottom:14 }}>
          <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
            <span style={{ fontSize:12,color:C.textSub }}>Amount</span>
            <span style={{ fontSize:14,fontWeight:600,color:C.text }}>{money(amountCents)}</span>
          </div>
          <div style={{ display:"flex",justifyContent:"space-between",marginBottom:6 }}>
            <span style={{ fontSize:12,color:C.textSub }}>From account</span>
            <span style={{ fontSize:13,color:C.text }}>{name}{last ? ` ···· ${last}` : ""}</span>
          </div>
          <div style={{ display:"flex",justifyContent:"space-between" }}>
            <span style={{ fontSize:12,color:C.textSub }}>Method</span>
            <span style={{ fontSize:13,color:C.text }}>ACH bank transfer</span>
          </div>
        </div>
        <div style={{ fontSize:12,color:C.textMuted,marginBottom:16,lineHeight:1.5 }}>
          ACH payments take 2–3 business days to settle and cannot be cancelled after submission.
        </div>
        <div style={{ display:"flex",gap:10 }}>
          <button onClick={onCancel} style={{ flex:1,padding:"11px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:13,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Cancel
          </button>
          <button onClick={onConfirm} style={{ flex:1,padding:"11px",background:C.gold,border:"none",borderRadius:8,fontSize:13,fontWeight:500,color:C.text,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Confirm payment
          </button>
        </div>
      </div>
    </div>
  );
}

function AmountInput({ amountInput, setAmountInput, amountCents, amountValid, payableCents }) {
  return (
    <div style={{ marginBottom:12 }}>
      <label style={{ fontSize:12,color:C.textSub,display:"block",marginBottom:4 }}>Amount to pay</label>
      <div style={{ position:"relative" }}>
        <span style={{ position:"absolute",left:12,top:"50%",transform:"translateY(-50%)",fontSize:14,color:C.textSub,pointerEvents:"none" }}>$</span>
        <input
          type="number"
          min="0.01"
          max={(payableCents / 100).toFixed(2)}
          step="0.01"
          value={amountInput}
          onChange={e => setAmountInput(e.target.value)}
          style={{ width:"100%",padding:"10px 10px 10px 24px",background:C.raised,border:`1px solid ${amountInput && !amountValid ? C.red : C.border}`,borderRadius:8,fontSize:14,color:C.text,fontFamily:"var(--m-font)",outline:"none" }}
        />
      </div>
      {amountInput && !amountValid && (
        <div style={{ fontSize:11,color:C.red,marginTop:3 }}>
          {amountCents <= 0 ? (!/^\d+(\.\d{1,2})?$/.test(amountInput.trim()) ? "Enter a valid dollar amount (e.g. 500.00)." : "Enter an amount greater than $0.") : `Amount cannot exceed ${money(payableCents)}.`}
        </div>
      )}
      {amountValid && amountCents < payableCents && (
        <div style={{ fontSize:11,color:C.amber,marginTop:3 }}>
          Partial payment — {money(payableCents - amountCents)} will remain. Only one bank transfer can be in progress at a time; the next payment can be submitted after this one settles (2–3 business days).
        </div>
      )}
    </div>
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
const onlyMethodId = (methods) => (methods.length === 1 ? methods[0].stripe_payment_method_id : null);

function ACHForm({ tenant, user, payableCents, pendingCents, onAmountChanged }) {
  const stripe   = useStripe();
  const navigate = useNavigate();

  const [step,             setStep]             = useState("idle");
  const [error,            setError]            = useState("");
  const [customerId,       setCustomerId]       = useState("");
  const [newPmId,          setNewPmId]          = useState("");
  const [newBankName,      setNewBankName]      = useState("");
  const [newLast4,         setNewLast4]         = useState("");
  // All active saved PMs; selectedMethodId is the one the user picks.
  const [savedMethods,     setSavedMethods]     = useState(() => peekPageState(METHODS) || []);
  const [selectedMethodId, setSelectedMethodId] = useState(() => onlyMethodId(savedMethods));
  const [loadingMethod,    setLoadingMethod]    = useState(() => !peekPageState(METHODS));
  // Set once the tenant starts choosing another bank, so a late answer doesn't undo what they are doing.
  const choosingRef = useRef(false);
  const [showConfirm,      setShowConfirm]      = useState(false);
  const [amountInput,      setAmountInput]      = useState((payableCents / 100).toFixed(2));
  const [submittedAmountCents, setSubmittedAmountCents] = useState(0);
  const submittingRef = useRef(false);

  useEffect(() => { setAmountInput((payableCents / 100).toFixed(2)); }, [payableCents]);

  // Strict whole-string validator: digits, optional decimal point, 1-2 decimal digits.
  // Rejects scientific notation (1e3), mixed chars (12abc), and extra decimals (1.234).
  const DOLLARS_RE   = /^\d+(\.\d{1,2})?$/;
  const trimmed      = amountInput.trim();
  const parsedAmount = DOLLARS_RE.test(trimmed) ? parseFloat(trimmed) : NaN;
  const amountCents  = Number.isFinite(parsedAmount) && parsedAmount > 0 ? Math.round(parsedAmount * 100) : 0;
  const amountValid  = amountCents > 0 && payableCents > 0 && amountCents <= payableCents;

  useEffect(() => {
    async function checkSaved() {
      if (!tenant?.id) { setLoadingMethod(false); return; }
      const methods = await loadMethods(tenant.id);
      setLoadingMethod(false);
      if (!methods || choosingRef.current) return;
      setSavedMethods(methods);
      // Auto-select only when there is exactly one method so the user never has to pick.
      // With two or more methods the user must make an explicit choice.
      setSelectedMethodId(prev => (methods.some(m => m.stripe_payment_method_id === prev) ? prev : onlyMethodId(methods)));
    }
    checkSaved();
  }, [tenant?.id]);

  async function linkBank() {
    if (!stripe) return;
    choosingRef.current = true;
    setStep("linking"); setError("");

    const { data, error: fnError } = await supabase.functions.invoke("create-setup-intent", {
      body: { tenant_id: tenant.id, customer_email: user.email, customer_name: tenant.name }
    });

    if (fnError || data?.error) { setError(fnError?.message || data?.error); setStep("idle"); return; }

    setCustomerId(data.customer_id);

    const { setupIntent, error: stripeError } = await stripe.collectBankAccountForSetup({
      clientSecret: data.client_secret,
      params: {
        payment_method_type: "us_bank_account",
        payment_method_data: { billing_details: { name: tenant.name, email: user.email } },
      },
    });

    if (stripeError) { setError(stripeError.message); setStep("idle"); return; }

    if (setupIntent?.status === "requires_confirmation") {
      const { setupIntent: confirmed, error: confirmError } = await stripe.confirmUsBankAccountSetup(data.client_secret);
      if (confirmError) { setError(confirmError.message); setStep("idle"); return; }

      const pm = confirmed?.payment_method;
      if (pm) {
        const pmId   = typeof pm === "string" ? pm : pm.id;
        const pmData = typeof pm === "object" ? pm : null;

        // Stripe often returns payment_method as a string ID after confirmation.
        // Always try to retrieve full details from the backend so bank_name and
        // last4 are stored accurately instead of falling back to placeholders.
        let bankName = pmData?.us_bank_account?.bank_name || null;
        let last4    = pmData?.us_bank_account?.last4     || null;

        setNewPmId(pmId);

        // Save with what we have, then enrich with real values from Stripe.
        const upsertPayload = {
          tenant_id:                tenant.id,
          stripe_customer_id:       data.customer_id,
          stripe_payment_method_id: pmId,
          bank_name: bankName || "Bank",
          last4:     last4    || "****",
          status:    "active",
        };
        const { error: upsertError } = await supabase.from("tenant_payment_methods")
          .upsert(upsertPayload, { onConflict: "stripe_payment_method_id", ignoreDuplicates: false });

        if (upsertError) { setError("Failed to save your bank account. Please try again."); setStep("idle"); return; }

        // Fetch real bank_name and last4 from Stripe via the backend.
        const { data: pmInfo } = await supabase.functions.invoke("get-payment-method-info", {
          body: { tenant_id: tenant.id, payment_method_id: pmId }
        });
        if (pmInfo?.bank_name) {
          bankName = pmInfo.bank_name;
          last4    = pmInfo.last4 || last4;
          await supabase.from("tenant_payment_methods")
            .update({ bank_name: bankName, last4: last4 || "****" })
            .eq("stripe_payment_method_id", pmId)
            .eq("tenant_id", tenant.id);
        }

        const resolvedBankName = bankName || "Bank account";
        const resolvedLast4    = last4    || "****";

        setNewBankName(resolvedBankName);
        setNewLast4(resolvedLast4);

        // Add the new PM to the list and select it without deactivating existing PMs.
        // Deactivation on add was a root cause of "wrong bank auto-selected":
        // adding a second bank silently removed the first, leaving only one choice.
        const newMethod = {
          tenant_id:                tenant.id,
          stripe_customer_id:       data.customer_id,
          stripe_payment_method_id: pmId,
          bank_name:                resolvedBankName,
          last4:                    resolvedLast4,
          status:                   "active",
        };
        setSavedMethods(prev => {
          const existing = prev.find(m => m.stripe_payment_method_id === pmId);
          if (existing) return prev.map(m => m.stripe_payment_method_id === pmId ? newMethod : m);
          return [newMethod, ...prev];
        });
        writePageState(METHODS, [newMethod, ...(peekPageState(METHODS) || []).filter(m => m.stripe_payment_method_id !== pmId)]);
        setSelectedMethodId(pmId);
        setStep("linked");
        return;
      }
    }
    // Stripe's window was closed, or it gave no account back: nothing is linked. Without this the screen spun forever.
    setError("No bank account was linked. You can try again whenever you're ready.");
    setStep("idle");
  }

  async function payNow() {
    // Prevent double-submit: a second click before the first resolves is a no-op.
    if (submittingRef.current) return;
    submittingRef.current = true;

    setShowConfirm(false);
    setStep("paying"); setError("");

    // Resolve only from active saved methods — never fall back to unverified newPmId
    // or stale selectedMethodId that no longer matches an active record.
    const pmId = selectedMethodId;
    const pm   = pmId ? savedMethods.find(m => m.stripe_payment_method_id === pmId) : null;

    if (!pmId || !pm) {
      setError("No bank account selected. Please select an account before paying.");
      setStep(savedMethods.length > 0 ? "idle" : "linked");
      submittingRef.current = false;
      return;
    }

    if (!isTrustedPm(pm)) {
      setError("Cannot process payment: account details could not be verified. Re-link your bank account or contact support.");
      setStep(savedMethods.length > 0 ? "idle" : "linked");
      submittingRef.current = false;
      return;
    }

    const custId = pm.stripe_customer_id;

    try {
      const { data, error: fnError } = await supabase.functions.invoke("create-payment-intent", {
        body: {
          tenant_id:         tenant.id,
          unit_id:           tenant.unit_id,
          amount_cents:      amountCents,
          purpose:           "rent",
          payment_method_id: pmId,
          customer_id:       custId,
        }
      });

      if (fnError || data?.error) {
        let details = data;
        if (fnError?.context?.clone) {
          try { details = await fnError.context.clone().json(); } catch { /* fall through */ }
        }
        if (details?.payment_intent_id) {
          setError(details.error || "Your payment needs reconciliation. Do not pay again. Contact your property manager.");
          setStep("reconcile");
          return;
        }
        setError(details?.error || fnError?.message);
        setStep(savedMethods.length > 0 ? "idle" : "linked");
        onAmountChanged();
        return;
      }

      if (!["processing", "succeeded"].includes(data?.status)) {
        setError("Payment wasn't submitted. Please check your bank account before trying again.");
        setStep(savedMethods.length > 0 ? "idle" : "linked");
        return;
      }
      invalidateTenantFinancials(tenant?.id);
      setSubmittedAmountCents(amountCents);
      setStep("success");
    } finally {
      submittingRef.current = false;
    }
  }

  if (loadingMethod) return (
    <div style={{ textAlign:"center",padding:"40px 0",color:C.textSub,fontSize:13 }}>Loading…</div>
  );

  if (step === "reconcile") return (
    <div role="alert" style={{ fontSize:13,color:C.textSub,lineHeight:1.6 }}>
      {error}
      <div style={{ marginTop:12 }}><Link to="/home">Back to home</Link></div>
    </div>
  );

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

  // Determine which PM to use in the confirmation modal.
  const confirmPm = savedMethods.find(m => m.stripe_payment_method_id === selectedMethodId)
    || (step === "linked" ? { bank_name: newBankName, last4: newLast4 } : null);

  // A pending ACH payment is in-flight — the bank cannot be changed retroactively.
  if (pendingCents > 0 && payableCents === 0 && step === "idle") return (
    <div>
      <div style={{ background:`${C.amber}10`,border:`1px solid ${C.amber}30`,borderRadius:9,padding:"14px 16px",marginBottom:12,fontSize:13,color:C.amber,lineHeight:1.6 }}>
        <div style={{ fontWeight:600,marginBottom:4 }}>ACH payment in progress</div>
        <div style={{ color:C.textSub }}>
          Your {money(pendingCents)} rent payment is being processed by your bank. ACH transfers take 2–3 business days to settle.
          If this was sent to the wrong bank account, contact your property manager — ACH payments cannot be recalled after submission.
        </div>
      </div>
    </div>
  );

  return (
    <div>
      {showConfirm && confirmPm && (
        <ConfirmModal
          pm={confirmPm}
          amountCents={amountCents}
          onConfirm={payNow}
          onCancel={()=>setShowConfirm(false)}
        />
      )}

      {error&&(
        <div style={{ background:"rgba(224,85,85,0.1)",border:`1px solid rgba(224,85,85,0.2)`,borderRadius:8,padding:"10px 14px",marginBottom:16,fontSize:13,color:C.red }}>{error}</div>
      )}

      {/* Multiple saved methods — require explicit selection */}
      {savedMethods.length > 1 && step !== "linking" && step !== "paying" && (()=>{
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
                  <div style={{ fontSize:11,color:C.textSub }}>{last ? `Account ending ···· ${last}` : "Account details not available"}</div>
                </div>
                {isSelected && (
                  <span style={{ fontSize:10,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Selected</span>
                )}
              </button>
            );
          })}
          {selectedMethodId && !pmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              The account details for this bank account couldn't be verified. Remove it and re-link to pay, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={setAmountInput} amountCents={amountCents} amountValid={amountValid} payableCents={payableCents} />
          <button
            onClick={()=>setShowConfirm(true)}
            disabled={!payEnabled}
            style={{ opacity:payEnabled ? 1 : 0.5,width:"100%",padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:payEnabled ? "pointer" : "default",fontFamily:"var(--m-font)",letterSpacing:"0.02em",marginBottom:10 }}
          >
            Pay {money(amountCents || payableCents)} →
          </button>
          <button onClick={linkBank} style={{ width:"100%",padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:12,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            + Add another bank account
          </button>
        </>
        );
      })()}

      {/* Single saved method */}
      {savedMethods.length === 1 && step !== "linking" && step !== "paying" && (()=>{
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
              <div style={{ fontSize:11,color:C.textSub }}>{last ? `Account ending ···· ${last}` : "Account details not available"}</div>
            </div>
            <span style={{ fontSize:10,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Linked</span>
          </div>
          {!pmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              The account details for this bank account couldn't be verified. Remove it and re-link to pay, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={setAmountInput} amountCents={amountCents} amountValid={amountValid} payableCents={payableCents} />
          <button
            onClick={()=>setShowConfirm(true)}
            disabled={!payEnabled}
            style={{ opacity:payEnabled ? 1 : 0.5,width:"100%",padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:payEnabled?"pointer":"default",fontFamily:"var(--m-font)",letterSpacing:"0.02em",marginBottom:10 }}
          >
            Pay {money(amountCents || payableCents)} →
          </button>
          <button onClick={()=>{ choosingRef.current = true; setSavedMethods([]); setSelectedMethodId(null); setStep("idle"); }} style={{ width:"100%",padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:12,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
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
              <div style={{ fontSize:11,color:C.textSub }}>{newLast4 && newLast4 !== "****" ? `Account ending ···· ${newLast4}` : "Account details not available"}</div>
            </div>
            <span style={{ fontSize:10,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5,flexShrink:0 }}>Linked</span>
          </div>
          {!newPmTrusted && (
            <div style={{ background:"rgba(220,38,38,0.08)",border:"1px solid rgba(220,38,38,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:12,fontSize:12,color:C.red,lineHeight:1.5 }}>
              Your bank account was linked but we couldn't retrieve the account details. Try linking again, or contact your property manager.
            </div>
          )}
          <AmountInput amountInput={amountInput} setAmountInput={setAmountInput} amountCents={amountCents} amountValid={amountValid} payableCents={payableCents} />
          <button
            onClick={()=>setShowConfirm(true)}
            disabled={!payEnabled}
            style={{ opacity:payEnabled ? 1 : 0.5,width:"100%",padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:payEnabled?"pointer":"default",fontFamily:"var(--m-font)",letterSpacing:"0.02em",marginBottom:10 }}
          >
            Pay {money(amountCents || payableCents)} →
          </button>
          <button onClick={()=>{ setStep("idle"); }} style={{ width:"100%",padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:12,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
            Use a different bank account
          </button>
        </>
        );
      })()}

      {/* No saved methods */}
      {savedMethods.length === 0 && step === "idle" && (
        <div style={{ textAlign:"center",padding:"16px 0" }}>
          <div style={{ width:52,height:52,borderRadius:"50%",background:`${C.blue}18`,border:`1px solid ${C.blue}33`,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 16px",fontSize:22 }}>🏦</div>
          <div style={{ fontSize:14,fontWeight:500,color:C.text,marginBottom:8 }}>Link your bank account</div>
          <div style={{ fontSize:13,color:C.textSub,lineHeight:1.6,marginBottom:24 }}>
            Connect your bank via ACH for free transfers.<br/>No fees — funds arrive in 2–3 business days.
          </div>
          <button onClick={linkBank} style={{ width:"100%",padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:"pointer",fontFamily:"var(--m-font)",letterSpacing:"0.02em" }}>
            Link bank account →
          </button>
        </div>
      )}

      {step === "linking" && (
        <div style={{ textAlign:"center",padding:"32px 0",color:C.textSub,fontSize:13,display:"flex",flexDirection:"column",alignItems:"center",gap:12 }}>
          <Spinner/><div>Connecting to your bank…</div>
        </div>
      )}

      {step === "paying" && (
        <div style={{ textAlign:"center",padding:"32px 0",color:C.textSub,fontSize:13,display:"flex",flexDirection:"column",alignItems:"center",gap:12 }}>
          <Spinner/><div>Submitting payment…</div>
        </div>
      )}

      <div style={{ fontSize:11,color:C.textMuted,textAlign:"center",marginTop:16 }}>
        ACH payments are free · Secured by Stripe · PCI DSS compliant
      </div>
    </div>
  );
}

export default function RentPaymentScreen() {
  const { tenant, user } = useTenant();
  const [read, setDue] = useState(null);
  const due = read ?? (tenant?.id ? getCachedRentDue(tenant.id) : null);   // last known amount until the check answers

  async function loadDue(background = false) {
    if (!background) {
      const cached = tenant?.id ? getCachedRentDue(tenant.id) : null;
      if (cached) setDue(cached);
      else setDue(null);
    }
    const version = getRentDueVersion();
    const { data, error } = A3_ENABLED
      ? await supabase.rpc("a3_pay_rent_due", { p_tenant: tenant.id })
      : await supabase.rpc("a2_pay_rent_due", { p_tenant: tenant.id });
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

  const payableCents = Number(due?.payable_cents) || 0;
  const pendingCents = Number(due?.pending_cents) || 0;
  const creditApplied = Number(due?.credit_applied_cents) || 0;
  const creditWaiting = Number(due?.credit_waiting_cents) || 0;
  const pastDueCents = Number(due?.past_due_cents) || 0;
  const rentLines = due?.rent_lines || [];
  const otherLines = due?.other_lines || [];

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
          {new Date().toLocaleDateString("en-US",{month:"long",year:"numeric"})}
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
            {payableCents>0&&<span style={{ fontSize:10,fontWeight:600,padding:"4px 10px",background:pastDueCents>0?"rgba(220,38,38,0.1)":"rgba(240,164,48,0.13)",color:pastDueCents>0?C.red:C.amber,borderRadius:20 }}>{pastDueCents>0?"Past due":"Due 1st"}</span>}
          </div>
          {due?.ledger_active && (rentLines.length>0 || pendingCents>0 || creditApplied>0 || creditWaiting>0 || otherLines.length>0) && (
            <div style={{ marginTop:16,paddingTop:14,borderTop:`1px solid ${C.border}`,fontSize:12,color:C.textSub,lineHeight:1.7 }}>
              {rentLines.map(l=>(
                <div key={l.charge_id} style={{ display:"flex",justifyContent:"space-between",gap:12 }}>
                  <span>{monthOf(l.due_date)} rent{l.past_due?" (past due)":""}{l.open_cents<l.amount_cents?` · ${money(l.amount_cents)} less ${money(l.amount_cents-l.open_cents)} already applied`:""}</span>
                  <span style={{ color:C.text }}>{money(l.open_cents)}</span>
                </div>
              ))}
              {pendingCents>0&&payableCents>0&&(
                <div style={{ display:"flex",justifyContent:"space-between",gap:12 }}><span>Payment still processing</span><span style={{ color:C.text }}>−{money(pendingCents)}</span></div>
              )}
              {creditApplied>0&&<div style={{ color:C.green }}>Includes a {money(creditApplied)} rental credit against this month's rent.</div>}
              {creditWaiting>0&&<div style={{ color:C.green }}>A {money(creditWaiting)} credit on your account will apply to your next rent charge.</div>}
              {otherLines.length>0&&(
                <div style={{ marginTop:8 }}>
                  <div style={{ fontWeight:600,color:C.text }}>Not included in this payment</div>
                  {otherLines.map(l=>(
                    <div key={l.category} style={{ display:"flex",justifyContent:"space-between",gap:12 }}><span>{l.category}{l.past_due?" (past due)":""}</span><span style={{ color:C.text }}>{money(l.open_cents)}</span></div>
                  ))}
                  <div style={{ color:C.textMuted,fontSize:11 }}>This screen pays rent only. Please pay these to your property manager.</div>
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
              <ACHForm tenant={tenant} user={user} payableCents={payableCents} pendingCents={pendingCents} onAmountChanged={loadDue}/>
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
