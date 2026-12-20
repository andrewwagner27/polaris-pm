import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/security.ts";

const MAX_AMOUNT_CENTS = 10_000_000; // $100,000 sanity cap
// Stripe remembers an Idempotency-Key for at least 24 hours. Past that, resending it could create a second charge.
const REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000;
const UNCONFIRMED = "We couldn't confirm your payment with Stripe. Wait a minute, then submit the same amount from the same account again. You won't be charged twice.";

const totalPayable = (due: Record<string, unknown>) => Number(due.total_payable_cents ?? due.payable_cents);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);

  let idempotencyKey: string | null = null;
  // True once Stripe may have received the charge. From then on only a definite refusal releases the payment slot.
  let sentToStripe = false;
  const supabase = adminClient();

  try {
    const body = await req.json();
    const { tenant_id, payment_method_id, customer_id } = body;
    // Only the tenant Pay Rent screen sends purpose "rent"; only then is the payment categorised as Rent.
    const isPayRent = body.purpose === "rent";
    // amount_cents must already be a whole integer — the client rounds before sending.
    // Reject fractional cents (e.g. 1234.5) so malformed or crafted requests are
    // refused rather than silently rounded to a different amount.
    const rawAmountCents = Number(body.amount_cents);
    if (!Number.isInteger(rawAmountCents)) {
      return json(req, { error: "Invalid amount" }, 400);
    }
    const amount_cents = rawAmountCents;

    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeSecretKey) throw new Error("STRIPE_SECRET_KEY not set");

    // ── Authorization: caller must be the signed-in tenant who owns tenant_id ──
    const caller = await getCaller(req, supabase);
    if (!caller?.user) return json(req, { error: "Authentication required" }, 401);

    if (!tenant_id || !customer_id || !payment_method_id) {
      return json(req, { error: "tenant_id, customer_id and payment_method_id are required" }, 400);
    }
    if (!Number.isFinite(amount_cents) || amount_cents <= 0 || amount_cents > MAX_AMOUNT_CENTS) {
      return json(req, { error: "Invalid amount" }, 400);
    }

    // Look up the property owner's Stripe Connect account via: tenant → unit → property → landlord
    const { data: tenant } = await supabase
      .from("tenants")
      .select("unit_id, user_id")
      .eq("id", tenant_id)
      .maybeSingle();

    if (!tenant || tenant.user_id !== caller.user.id) {
      return json(req, { error: "Not authorized for this tenant" }, 403);
    }

    // The ledger sets the amount. The client's figure must match it, so a stale screen or an edited request can't overcharge.
    if (!isPayRent) return json(req, { error: "Only rent can be paid here" }, 400);
    const { data: due, error: dueError } = await supabase.rpc("a2_pay_rent_internal", { p_tenant: tenant_id });
    if (dueError || !due?.ledger_active) {
      return json(req, { error: "Online rent payment isn't available yet. Please contact your property manager." }, 409);
    }
    // Everything due: rent plus late fees and other charges. payable_cents is rent alone (the database splits the
    // payment across the charges when it is recorded: a2_pin_pay_rent).
    const payableCents = totalPayable(due);
    if (!(payableCents > 0)) return json(req, { error: "There's nothing to pay right now." }, 409);
    if (amount_cents > payableCents) {
      return json(req, { error: "The amount due has changed. Please review it and try again." }, 409);
    }

    // Always require an exact active payment-method record regardless of Stripe
    // customer metadata — a removed or inactive method must be blocked even if
    // it was once attached to the right customer.
    // Fetch the DB record and the Stripe payment method object in parallel.
    const [savedMethodResult, methodRes] = await Promise.all([
      supabase
        .from("tenant_payment_methods")
        .select("id")
        .eq("tenant_id", tenant_id)
        .eq("stripe_customer_id", customer_id)
        .eq("stripe_payment_method_id", payment_method_id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle(),
      fetch(`https://api.stripe.com/v1/payment_methods/${encodeURIComponent(payment_method_id)}`, {
        headers: { Authorization: `Bearer ${stripeSecretKey}` },
      }),
    ]);
    if (!savedMethodResult.data) {
      return json(req, { error: "Payment method does not belong to this tenant" }, 403);
    }
    const method = await methodRes.json();

    // Verify the bank account is active on Stripe: type, customer attachment,
    // and last4 must all be present (last4 is absent on a detached or non-ACH method).
    if (!methodRes.ok || method.error || method.type !== "us_bank_account"
        || method.customer !== customer_id || !method.us_bank_account?.last4) {
      return json(req, { error: "Choose a verified bank account linked to your tenant profile." }, 403);
    }

    const unit_id = tenant.unit_id || null;

    // Resolve lease membership so the idempotency token and payment are lease-scoped.
    // Pre-migration: lease_tenants does not exist → 42P01 → fall back to tenant-level (lease_id = null).
    // Post-migration: table exists, so any error other than 42P01 is unexpected and must surface.
    // The APPLICABLE lease (STAGED_20261208: newest started lease, so a renewal never prices or locks the old
    // one). Before that migration the function doesn't exist (PGRST202/42883): single-membership lookup as before,
    // which refuses (503) rather than guess when a tenant is on two leases.
    let lease_id: string | null = null;
    const { data: currentLease, error: currentErr } = await supabase.rpc("lease_current_for_tenant", { p_tenant: tenant_id });
    if (!currentErr) {
      lease_id = typeof currentLease === "string" ? currentLease : null;
    } else if (currentErr.code === "PGRST202" || currentErr.code === "42883") {
      const { data: leaseMember, error: leaseLookupError } = await supabase
        .from("lease_tenants")
        .select("lease_id")
        .eq("tenant_id", tenant_id)
        .maybeSingle();
      if (leaseLookupError && leaseLookupError.code !== "42P01") {
        return json(req, { error: "Could not verify lease membership. Please try again." }, 503);
      }
      lease_id = leaseMember?.lease_id ?? null;
    } else {
      return json(req, { error: "Could not verify lease membership. Please try again." }, 503);
    }

    // The owner's Stripe account: tenant → unit → property → properties.owner_email → landlords.email.
    const { data: unit } = unit_id
      ? await supabase.from("units").select("property_id").eq("id", unit_id).maybeSingle()
      : { data: null };
    const { data: property } = unit?.property_id
      ? await supabase.from("properties").select("owner_email").eq("id", unit.property_id).maybeSingle()
      : { data: null };
    const { data: landlord } = property?.owner_email
      ? await supabase.from("landlords").select("stripe_account_id, stripe_onboarded").eq("email", property.owner_email).eq("stripe_onboarded", true).maybeSingle()
      : { data: null };

    const ownerStripeAccountId = landlord?.stripe_onboarded ? landlord?.stripe_account_id : null;
    // Never collect rent that has no route to the owner.
    if (!ownerStripeAccountId) {
      return json(req, { error: "Online rent payment isn't set up for your property yet, so nothing was charged. Please pay your property manager directly for now." }, 409);
    }

    // A saved onboarding flag can be stale or belong to another Stripe mode/account.
    // Check the destination with the same key that will create the charge.
    const ownerRes = await fetch(`https://api.stripe.com/v1/accounts/${encodeURIComponent(ownerStripeAccountId)}`, {
      headers: { Authorization: `Bearer ${stripeSecretKey}` },
    });
    const owner = await ownerRes.json();
    if (!ownerRes.ok || owner.id !== ownerStripeAccountId || owner.details_submitted !== true
        || owner.charges_enabled !== true || owner.payouts_enabled !== true || owner.capabilities?.transfers !== "active") {
      return json(req, { error: "Your property manager's payment account isn't ready. Nothing was charged. Please contact them." }, 409);
    }

    // 5% platform fee
    const platformFee = Math.round(amount_cents * 0.05);

    // ── DB-backed idempotency: one in-flight token per tenant ──
    // The context fingerprint is stable across the 10-minute bucket boundary that made the
    // old time-based key unsafe. If two concurrent requests share the same context they get
    // the same token → Stripe deduplicates to one charge. If a previous token for this
    // tenant is still pending with a DIFFERENT context (another payment method or ledger
    // state), we reject before calling Stripe.
    const tokenContext = [tenant_id, payment_method_id, amount_cents, due.open_rent_cents, due.pending_cents, due.other_payable_cents ?? 0].join(":");
    const { data: tokenRows, error: tokenErr } = await supabase.rpc("acquire_payment_token", {
      p_tenant: tenant_id,
      p_context: tokenContext,
      ...(lease_id ? { p_lease_id: lease_id } : {}),
    });
    if (tokenErr || !tokenRows?.length) {
      return json(req, { error: "Could not secure a payment slot. Please try again." }, 409);
    }
    idempotencyKey = tokenRows[0].token;
    if (!tokenRows[0].is_new && tokenRows[0].context !== tokenContext) {
      return json(req, { error: "A payment is already being processed. Please wait and check your payment history before trying again." }, 409);
    }
    if (!tokenRows[0].is_new) {
      const { data: slot } = await supabase.from("payment_idempotency_tokens").select("created_at").eq("id", idempotencyKey).maybeSingle();
      if (!slot?.created_at || Date.now() - new Date(slot.created_at).getTime() > REPLAY_WINDOW_MS) {
        idempotencyKey = null;
        return json(req, { error: "An earlier payment is still unconfirmed. Do not pay again. Contact your property manager." }, 409);
      }
    }
    // The balance above was read before this request held the payment slot. A co-tenant's payment can complete in
    // between (its payments row is written before its slot is released), so two $1,000 payments could both pass a
    // $1,500 check. Re-read now that the slot is ours; only a new slot needs it (a reused slot is the same request).
    if (tokenRows[0].is_new) {
      const { data: dueNow, error: dueNowError } = await supabase.rpc("a2_pay_rent_internal", { p_tenant: tenant_id });
      if (dueNowError || !dueNow?.ledger_active || amount_cents > totalPayable(dueNow)) {
        await supabase.from("payment_idempotency_tokens").update({ status: "failed" }).eq("id", idempotencyKey);
        idempotencyKey = null;
        return json(req, { error: "The amount due has changed. Please review it and try again." }, 409);
      }
    }

    // Build payment intent params
    const params: Record<string, string> = {
      amount: String(amount_cents),
      currency: "usd",
      customer: customer_id,
      payment_method: payment_method_id,
      "payment_method_types[]": "us_bank_account",
      confirm: "true",
      // The tenant accepted the ACH mandate during the bank-linking SetupIntent.
      // Reuse that mandate; never invent a customer IP address or user agent.
      "metadata[tenant_id]": tenant_id,
      "metadata[unit_id]": unit_id || "",
      ...(isPayRent ? { "metadata[purpose]": "rent" } : {}),
    };

    // If owner has a connected Stripe account, route funds there minus 5%
    if (ownerStripeAccountId) {
      params["application_fee_amount"] = String(platformFee);
      params["transfer_data[destination]"] = ownerStripeAccountId;
      params["metadata[owner_stripe_account]"] = ownerStripeAccountId;
      params["metadata[platform_fee_cents]"] = String(platformFee);
    }

    // A dropped connection or a Stripe 5xx doesn't say whether the charge was made. The same Idempotency-Key returns
    // the original result, so ask again; if it is still unknown, the slot stays 'pending' and a later try replays it.
    const submitCharge = () => fetch("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": idempotencyKey as string,
      },
      body: new URLSearchParams(params),
    });
    let paymentIntent: Record<string, any> | null = null;
    let paymentStatus = 0;
    sentToStripe = true;
    for (let attempt = 0; attempt < 3 && !paymentIntent; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      try {
        const paymentRes = await submitCharge();
        paymentStatus = paymentRes.status;
        const body = await paymentRes.json();
        if (paymentRes.status < 500 && paymentRes.status !== 409 && body?.error?.type !== "idempotency_error") paymentIntent = body;
      } catch (err) {
        console.error("[create-payment-intent] no usable Stripe answer", paymentStatus, (err as Error).message);
      }
    }
    if (!paymentIntent) return json(req, { error: UNCONFIRMED }, 503);
    if (paymentStatus >= 400 || paymentIntent.error) {
      await supabase.from("payment_idempotency_tokens").update({ status: "failed" }).eq("id", idempotencyKey);
      return json(req, { error: paymentIntent.error?.message || "Payment could not be submitted" }, 400);
    }
    if (!paymentIntent.id || !["processing", "succeeded"].includes(paymentIntent.status)) {
      await supabase.from("payment_idempotency_tokens").update({ status: "failed" }).eq("id", idempotencyKey);
      return json(req, { error: "Payment wasn't submitted. Your bank may need verification. Please check your saved bank account." }, 409);
    }

    // Record pending payment, once: Stripe replays the same payment intent for a repeated request, and the index enforces one row.
    const { error: recordError } = await supabase.from("payments").upsert([{
      tenant_id,
      unit_id,
      lease_id: lease_id || null,
      amount_cents,
      platform_fee_cents: ownerStripeAccountId ? platformFee : 0,
      owner_stripe_account: ownerStripeAccountId || null,
      status: "pending",
      stripe_payment_intent_id: paymentIntent.id,
      source: "ach",
      ...(isPayRent ? { category: "Rent", origin: "tenant_pay_rent" } : {}),
    }], { onConflict: "stripe_payment_intent_id", ignoreDuplicates: true });

    if (recordError) {
      // Token stays 'pending' — do NOT release it. The charge was submitted; retrying
      // risks a second charge. The user is told not to pay again.
      console.error("[create-payment-intent] payment recording failed", paymentIntent.id);
      return json(req, { error: "Your payment was submitted, but its record could not be saved. Do not pay again. Contact your property manager.", payment_intent_id: paymentIntent.id }, 503);
    }

    await supabase.from("payment_idempotency_tokens").update({ status: "committed" }).eq("id", idempotencyKey);

    // Fire-and-forget: payment submitted confirmation email to tenant.
    // Failure is logged but never fails the payment response.
    (async () => {
      try {
        const resendKey = Deno.env.get("RESEND_API_KEY");
        if (!resendKey) return;
        const { data: tenantInfo } = await supabase
          .from("tenants")
          .select("name, email")
          .eq("id", tenant_id)
          .maybeSingle();
        if (!tenantInfo?.email) return;
        const firstName = (tenantInfo.name || "Resident").split(" ")[0];
        const dollars = (amount_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${resendKey}` },
          body: JSON.stringify({
            from: "Modus Property Management <notifications@getmodusam.com>",
            to: tenantInfo.email,
            subject: `Payment submitted — $${dollars}`,
            html: `
              <div style="background:#0A0B0D;padding:32px 20px;font-family:'Helvetica Neue',sans-serif;">
                <div style="background:#111316;border:1px solid #252930;border-radius:12px;max-width:560px;margin:0 auto;overflow:hidden;">
                  <div style="padding:24px 32px 20px;border-bottom:1px solid #252930;">
                    <p style="margin:0;font-size:11px;font-weight:600;color:#5C6270;letter-spacing:0.16em;text-transform:uppercase;">MODUS PROPERTY MANAGEMENT</p>
                    <h2 style="margin:8px 0 0;font-size:22px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif;">Payment Submitted</h2>
                  </div>
                  <div style="padding:24px 32px;">
                    <p style="color:#9095A0;font-size:14px;margin:0 0 20px;">Hi ${firstName}, your payment has been submitted and is now processing.</p>
                    <div style="background:#181C21;border-radius:8px;padding:16px;margin-bottom:20px;">
                      <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #252930;">
                        <span style="font-size:13px;color:#9095A0;">Amount</span>
                        <span style="font-size:13px;font-weight:600;color:#EDEAE2;">$${dollars}</span>
                      </div>
                      <div style="display:flex;justify-content:space-between;padding:8px 0;">
                        <span style="font-size:13px;color:#9095A0;">Status</span>
                        <span style="font-size:13px;color:#C9A96E;">Processing (3–5 business days)</span>
                      </div>
                    </div>
                    <p style="color:#5C6270;font-size:13px;margin:0 0 24px;">ACH bank transfers typically settle within 3–5 business days. You'll receive another email once your payment is confirmed.</p>
                    <a href="https://getmodusam.com/pay" style="display:inline-block;padding:12px 24px;background:#7A5C2E;color:#C9A96E;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;">View payment history →</a>
                  </div>
                  <div style="padding:16px 32px;border-top:1px solid #252930;">
                    <p style="margin:0;font-size:11px;color:#5C6270;">Modus Property Management · Lakewood, OH</p>
                  </div>
                </div>
              </div>
            `,
          }),
        });
      } catch (emailErr) {
        console.error("[create-payment-intent] submitted email failed:", emailErr);
      }
    })();

    return json(req, {
      payment_intent_id: paymentIntent.id,
      status: paymentIntent.status,
    });

  } catch (err) {
    if (sentToStripe) {
      console.error("[create-payment-intent] failed after submitting", (err as Error).message);
      return json(req, { error: UNCONFIRMED }, 503);
    }
    if (idempotencyKey) {
      try {
        await supabase.from("payment_idempotency_tokens").update({ status: "failed" }).eq("id", idempotencyKey);
      } catch { /* best-effort release */ }
    }
    return json(req, { error: err.message }, 400);
  }
});
