import { useNavigate } from 'react-router-dom';
import { useState, useEffect } from "react";
import { stripePromise } from "./lib/stripeClient";
import { Elements, useStripe } from "@stripe/react-stripe-js";
import { supabase } from "./supabase";
import TenantLayout from "./TenantLayout";
import { useTenant } from "./useTenant";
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

function ACHForm({ tenant, user, payableCents, onAmountChanged }) {
  const stripe   = useStripe();
  const navigate = useNavigate();

  const [step,            setStep]            = useState("idle");
  const [error,           setError]           = useState("");
  const [customerId,      setCustomerId]      = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");
  const [bankName,        setBankName]        = useState("");
  const [last4,           setLast4]           = useState("");
  const [savedMethod,     setSavedMethod]     = useState(null);
  const [loadingMethod,   setLoadingMethod]   = useState(true);

  // The tenant's active saved bank. Also re-read after a cancelled or failed re-link, so the still-active
  // saved account comes back instead of disappearing until the page is reloaded.
  async function readSaved() {
    // Use maybeSingle + limit(1) so multiple active rows (caused by prior duplicate upserts)
    // don't throw and silently hide the saved method.
    const { data, error: loadError } = await supabase.from("tenant_payment_methods")
      .select("*")
      .eq("tenant_id", tenant.id)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (loadError) setError("We couldn't load your saved bank account. Refresh the page to try again.");
    setSavedMethod(data || null);
  }

  useEffect(() => {
    async function checkSaved() {
      if (!tenant?.id) { setLoadingMethod(false); return; }
      await readSaved();
      setLoadingMethod(false);
    }
    checkSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- readSaved only reads tenant.id
  }, [tenant?.id]);

  // Linking stopped without a new bank (closed the bank window, or Stripe returned no account).
  function linkStopped(message) {
    setError(message);
    setStep("idle");
    if (tenant?.id) readSaved();
  }

  async function linkBank() {
    if (!stripe) return;
    setStep("linking"); setError("");

    const { data, error: fnError } = await supabase.functions.invoke("create-setup-intent", {
      body: { tenant_id: tenant.id, customer_email: user.email, customer_name: tenant.name }
    });

    if (fnError || data?.error) { linkStopped(fnError?.message || data?.error); return; }

    setCustomerId(data.customer_id);

    const { setupIntent, error: stripeError } = await stripe.collectBankAccountForSetup({
      clientSecret: data.client_secret,
      params: {
        payment_method_type: "us_bank_account",
        payment_method_data: { billing_details: { name: tenant.name, email: user.email } },
      },
    });

    if (stripeError) { linkStopped(stripeError.message); return; }

    // Closing Stripe's bank window returns the SetupIntent unconfirmed with no error.
    if (setupIntent?.status !== "requires_confirmation") {
      linkStopped(setupIntent?.status === "requires_payment_method" ? "Bank linking was cancelled. Nothing was saved." : "Your bank couldn't be linked. Please try again.");
      return;
    }

    const { setupIntent: confirmed, error: confirmError } = await stripe.confirmUsBankAccountSetup(data.client_secret);
    if (confirmError) { linkStopped(confirmError.message); return; }

    const pm = confirmed?.payment_method;
    if (!pm || confirmed?.status !== "succeeded") {
      linkStopped("Your bank couldn't be verified. Nothing was saved. Please try again, or contact management.");
      return;
    }
    const pmId   = typeof pm === "string" ? pm : pm.id;
    const pmData = typeof pm === "object" ? pm : null;
    setPaymentMethodId(pmId);
    setBankName(pmData?.us_bank_account?.bank_name || "Bank account");
    setLast4(pmData?.us_bank_account?.last4 || "****");

    // Atomic bank replacement: save the new method FIRST, then retire the old one.
    // If the upsert fails the previous method stays active (no gap in coverage).
    // If the deactivation fails there are two active rows, but checkSaved orders by
    // created_at DESC so the new method is always returned first.
    const { error: upsertError } = await supabase.from("tenant_payment_methods").upsert({
      tenant_id:                tenant.id,
      stripe_customer_id:       data.customer_id,
      stripe_payment_method_id: pmId,
      bank_name: pmData?.us_bank_account?.bank_name || "Bank",
      last4:     pmData?.us_bank_account?.last4 || "****",
      status:    "active",
    }, { onConflict: "stripe_payment_method_id", ignoreDuplicates: false });

    if (upsertError) { linkStopped("Failed to save your bank account. Please try again."); return; }

    // Only deactivate old methods after the new one is confirmed saved.
    await supabase.from("tenant_payment_methods")
      .update({ status: "inactive" })
      .eq("tenant_id", tenant.id)
      .eq("status", "active")
      .neq("stripe_payment_method_id", pmId);

    setSavedMethod({
      tenant_id: tenant.id,
      stripe_customer_id: data.customer_id,
      stripe_payment_method_id: pmId,
      bank_name: pmData?.us_bank_account?.bank_name || "Bank",
      last4: pmData?.us_bank_account?.last4 || "****",
      status: "active",
    });

    setStep("linked");
  }

  async function payNow() {
    const pmId   = paymentMethodId || savedMethod?.stripe_payment_method_id;
    const custId = customerId      || savedMethod?.stripe_customer_id;
    setStep("paying"); setError("");

    const { data, error: fnError } = await supabase.functions.invoke("create-payment-intent", {
      body: {
        tenant_id:         tenant.id,
        unit_id:           tenant.unit_id,
        amount_cents:      payableCents,   // the server refuses anything but the ledger's own figure
        purpose:           "rent",   // explicit Pay Rent workflow → categorised as Rent server-side
        payment_method_id: pmId,
        customer_id:       custId,
      }
    });

    if (fnError || data?.error) {
      let details = data;
      // Supabase returns non-2xx function bodies on FunctionsHttpError.context.
      if (fnError?.context?.clone) {
        try { details = await fnError.context.clone().json(); } catch { /* Keep generic error below. */ }
      }
      if (details?.payment_intent_id) {
        setError(details.error || "Your payment needs reconciliation. Do not pay again. Contact your property manager.");
        setStep("reconcile");
        return;
      }
      setError(details?.error || fnError?.message);
      setStep(savedMethod ? "idle" : "linked");
      onAmountChanged();
      return;
    }

    if (!["processing", "succeeded"].includes(data?.status)) {
      setError("Payment wasn't submitted. Please check your bank account before trying again.");
      setStep(savedMethod ? "idle" : "linked");
      return;
    }
    // Invalidate cached financial data so Home and Pay Rent refresh after payment.
    invalidateTenantFinancials(tenant?.id);
    setStep("success");
  }

  if (loadingMethod) return (
    <div style={{ textAlign:"center",padding:"40px 0",color:C.textSub,fontSize:13 }}>Loading…</div>
  );

  if (step === "reconcile") return (
    <div role="alert" style={{ fontSize:13,color:C.textSub,lineHeight:1.6 }}>
      {error}
      <div style={{ marginTop:12 }}><a href="/home">Back to home</a></div>
    </div>
  );

  if (step === "success") return (
    <div style={{ textAlign:"center",padding:"32px 0" }}>
      <div style={{ width:64,height:64,borderRadius:"50%",background:`${C.green}18`,border:`1px solid ${C.green}33`,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 18px",fontSize:26,color:C.green }}>✓</div>
      <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-title)",fontWeight:600,color:C.text,marginBottom:6 }}>Payment submitted</div>
      <div style={{ fontSize:13,color:C.textSub,marginBottom:6 }}>{money(payableCents)} via ACH bank transfer</div>
      <div style={{ fontSize:12,color:C.textMuted,marginBottom:28 }}>Your payment is processing. Your balance updates after Stripe confirms settlement.</div>
      <button onClick={()=>navigate("/home")} style={{ padding:"11px 28px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:13,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
        ← Back to home
      </button>
    </div>
  );

  const effectiveSaved = savedMethod || (step === "linked" ? { bank_name: bankName, last4 } : null);

  return (
    <div>
      {error&&(
        <div style={{ background:"rgba(224,85,85,0.1)",border:`1px solid rgba(224,85,85,0.2)`,borderRadius:8,padding:"10px 14px",marginBottom:16,fontSize:13,color:C.red }}>{error}</div>
      )}

      {effectiveSaved && step !== "linking" && step !== "paying" && (
        <>
          <div style={{ background:C.raised,border:`1px solid ${C.border}`,borderRadius:9,padding:"14px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:12 }}>
            <div style={{ width:38,height:38,borderRadius:8,background:`${C.green}18`,border:`1px solid ${C.green}33`,display:"flex",alignItems:"center",justifyContent:"center",color:C.green,fontSize:16 }}>🏦</div>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:13,fontWeight:500,color:C.text }}>{effectiveSaved.bank_name}</div>
              <div style={{ fontSize:11,color:C.textSub }}>Account ending ···· {effectiveSaved.last4}</div>
            </div>
            <span style={{ fontSize:10,fontWeight:600,padding:"3px 8px",background:`${C.green}15`,color:C.green,borderRadius:5 }}>Linked</span>
          </div>
          <button onClick={payNow} disabled={!(payableCents > 0)} style={{ opacity:payableCents > 0 ? 1 : 0.5,width:"100%",padding:"13px",background:C.gold,border:"none",borderRadius:8,fontSize:14,fontWeight:500,color:C.text,cursor:"pointer",fontFamily:"var(--m-font)",letterSpacing:"0.02em",marginBottom:10 }}>
            Pay {money(payableCents)} →
          </button>
          {savedMethod && (
            <button onClick={()=>{ setSavedMethod(null); setStep("idle"); }} style={{ width:"100%",padding:"10px",background:"transparent",border:`1px solid ${C.border}`,borderRadius:8,fontSize:12,color:C.textSub,cursor:"pointer",fontFamily:"var(--m-font)" }}>
              Use a different bank account
            </button>
          )}
        </>
      )}

      {!effectiveSaved && step === "idle" && (
        <div style={{ textAlign:"center",padding:"16px 0" }}>
          <div style={{ width:52,height:52,borderRadius:"50%",background:`${C.blue}18`,border:`1px solid ${C.blue}33`,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto 16px",fontSize:22 }}>🏦</div>
          <div style={{ fontSize:14,fontWeight:500,color:C.text,marginBottom:8 }}>Link your bank account</div>
          <div style={{ fontSize:13,color:C.textSub,lineHeight:1.6,marginBottom:24 }}>
            Connect your bank via ACH for free transfers.<br/>No fees — payments usually settle in 3–5 business days.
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
  const [due, setDue] = useState(null);   // from the tenant's ledger; null while loading

  async function loadDue(background = false) {
    if (!background) {
      // Show cached data immediately if available; fall through to fetch regardless.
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
      loadDue(true);   // background refresh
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

        {/* Receivables not active: one short explanation instead of an empty amount and a repeated notice below it */}
        {due && (!due.ledger_active || due.online_available === false) && (
          <div role="status" style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"20px 22px",marginBottom:14 }}>
            <div style={{ fontSize:16,fontWeight:600,color:C.text,marginBottom:6 }}>
              {due.unavailable ? "Payment availability couldn’t be verified" : "Online payment isn't available yet"}
            </div>
            <div style={{ fontSize:14,color:C.textSub,lineHeight:1.6 }}>
              {due.unavailable
                ? "Refresh this page or confirm payment instructions with management before sending a payment."
                : "Pay rent as described in your lease. If you need payment instructions, message management."}
            </div>
            <div style={{ fontSize:13,color:C.textMuted,marginTop:12 }}>Unit {tenant?.unit||"—"} · {tenant?.property||"—"}</div>
          </div>
        )}

        {/* Amount summary */}
        {due?.ledger_active && due.online_available !== false && (
        <div style={{ background:C.surface,borderRadius:16,boxShadow:"0 1px 2px rgba(24,24,27,0.04), 0 4px 16px rgba(24,24,27,0.04)",padding:"20px 22px",marginBottom:14 }}>
          <div style={{ display:"flex",alignItems:"flex-start",justifyContent:"space-between" }}>
            <div>
              <div style={{ fontSize:12,fontWeight:600,color:C.textSub,marginBottom:8 }}>Amount due</div>
              <div style={{ fontFamily:"var(--m-font)",fontSize:"var(--m-fs-stat)", fontVariantNumeric:"tabular-nums",fontWeight:600,color:C.gold,lineHeight:1 }}>
                {due?.ledger_active ? money(payableCents) : "—"}
              </div>
              {due?.ledger_active && payableCents===0 && <div style={{ fontSize:12,color:C.green,marginTop:6 }}>{pendingCents>0 ? `Your ${money(pendingCents)} payment is processing. Nothing more to pay right now.` : "Nothing to pay right now."}</div>}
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

        {/* Autopay toggle — only where online payment is available */}
        {due?.ledger_active && due.online_available !== false && <AutopayUnavailable/>}

        {/* Payment form (only where a payment can actually be made or its absence explained) */}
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
              <ACHForm tenant={tenant} user={user} payableCents={payableCents} onAmountChanged={loadDue}/>
            </Elements>
          )}
        </div>
        )}

        {/* Wallet link: only when online payment is actually available */}
        {due?.ledger_active && due.online_available !== false && (
          <div style={{ marginTop:12,textAlign:"center" }}>
            <a href="/wallet" style={{ display:"inline-flex",alignItems:"center",minHeight:44,fontSize:13,color:C.gold,textDecoration:"none" }}>
              Manage saved bank accounts →
            </a>
          </div>
        )}
      </div>
    </TenantLayout>
  );
}
