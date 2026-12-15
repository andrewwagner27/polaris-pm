import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/security.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });

  try {
    const { tenant_id, customer_email, customer_name, action, setup_intent_id, workflow, stage } = await req.json();

    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeSecretKey) throw new Error("STRIPE_SECRET_KEY not set");

    // ── Authorization: caller must be the signed-in tenant who owns tenant_id ──
    const supabase = adminClient();
    const caller = await getCaller(req, supabase);
    if (!caller?.user) return json(req, { error: "Authentication required" }, 401);
    if (!tenant_id) return json(req, { error: "tenant_id required" }, 400);

    const { data: tenant } = await supabase
      .from("tenants")
      .select("id, user_id")
      .eq("id", tenant_id)
      .maybeSingle();
    if (!tenant || tenant.user_id !== caller.user.id) {
      return json(req, { error: "Not authorized for this tenant" }, 403);
    }

    if (action === "status" || action === "record_stage") {
      let query = supabase.from("tenant_bank_setup_attempts").select("*")
        .eq("tenant_id", tenant_id).eq("user_id", caller.user.id);
      if (setup_intent_id) query = query.eq("stripe_setup_intent_id", setup_intent_id);
      else query = query.is("finalized_at", null);
      const { data: attempts, error } = await query.order("created_at", { ascending: false }).limit(8);
      if (error) throw error;
      if (action === "record_stage") {
        if (!setup_intent_id || !attempts?.[0] || !["collection_closed", "collection_failed", "confirmation_failed"].includes(stage)) {
          return json(req, { error: "Invalid setup attempt" }, 400);
        }
        const { error: stageError } = await supabase.from("tenant_bank_setup_attempts").update({ stage })
          .eq("stripe_setup_intent_id", setup_intent_id).is("finalized_at", null);
        if (stageError) throw stageError;
        return json(req, { status: "recorded" });
      }
      if (setup_intent_id && !attempts?.length) return json(req, { error: "Setup attempt not found" }, 404);
      for (const attempt of attempts || []) {
        const url = new URL("https://api.stripe.com/v1/setup_intents/" + encodeURIComponent(attempt.stripe_setup_intent_id));
        url.searchParams.append("expand[]", "payment_method");
        const response = await fetch(url, { headers: { Authorization: "Bearer " + stripeSecretKey } });
        const intent = await response.json();
        if (!response.ok || intent.customer !== attempt.stripe_customer_id || intent.metadata?.tenant_id !== tenant_id) {
          throw new Error("Could not verify the bank setup with Stripe.");
        }
        const verification = intent.next_action?.verify_with_microdeposits;
        if (intent.status === "requires_action" && intent.next_action?.type === "verify_with_microdeposits" && verification?.hosted_verification_url) {
          const verificationUrl = new URL(verification.hosted_verification_url);
          if (verificationUrl.protocol !== "https:" || verificationUrl.hostname !== "payments.stripe.com") {
            throw new Error("Stripe returned an invalid verification address.");
          }
          const { error: pendingError } = await supabase.from("tenant_bank_setup_attempts").update({ stage: "verification_pending" })
            .eq("stripe_setup_intent_id", attempt.stripe_setup_intent_id).is("finalized_at", null);
          if (pendingError) throw pendingError;
          return json(req, { status: "pending", verificationUrl: verificationUrl.href });
        }
        if (intent.status === "processing") return json(req, { status: "processing" });
        if (intent.status === "succeeded") {
          const method = intent.payment_method;
          if (!intent.mandate || method?.type !== "us_bank_account" || method.customer !== attempt.stripe_customer_id
              || !method.us_bank_account?.bank_name || !/^\d{4}$/.test(method.us_bank_account?.last4 || "")) {
            throw new Error("Stripe did not return verified bank account details.");
          }
          const { data: saved, error: saveError } = await supabase.rpc("save_verified_tenant_bank", {
            p_intent: attempt.stripe_setup_intent_id, p_tenant: tenant_id, p_user: caller.user.id,
            p_customer: attempt.stripe_customer_id, p_method: method.id,
            p_bank: method.us_bank_account.bank_name, p_last4: method.us_bank_account.last4,
          });
          if (saveError) {
            const { error: stageError } = await supabase.from("tenant_bank_setup_attempts").update({ stage: "save_failed" })
              .eq("stripe_setup_intent_id", attempt.stripe_setup_intent_id).is("finalized_at", null);
            if (stageError) console.error("Could not record bank setup save failure");
            return json(req, { status: "error", retryable: true, message: "Stripe verified your bank, but Modus couldn't save it. Check verification again to retry." });
          }
          if (saved) return json(req, { status: "linked", method: saved });
        }
        if (intent.status === "requires_payment_method" && intent.last_setup_error) {
          const wasPending = attempt.stage === "verification_pending";
          await supabase.from("tenant_bank_setup_attempts").update({ stage: wasPending ? "verification_failed" : "confirmation_failed" })
            .eq("stripe_setup_intent_id", attempt.stripe_setup_intent_id).is("finalized_at", null);
          if (wasPending || attempt.stage === "verification_failed") {
            return json(req, { status: "failed", message: "Bank verification couldn't be completed. Please link the account again." });
          }
        }
      }
      return json(req, { status: "idle" });
    }

    // Retrieve existing Stripe customer or create a new one.
    // Always reusing the same customer ensures that saved payment methods (attached to it)
    // remain valid for future payments. Creating a new customer on every setup-intent
    // was the root cause of the "bank account disappears" bug.
    let customerId: string | null = null;

    const { data: existingSaved } = await supabase
      .from("tenant_payment_methods")
      .select("stripe_customer_id")
      .eq("tenant_id", tenant_id)
      .not("stripe_customer_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (workflow === "resumable" && !existingSaved?.stripe_customer_id) {
      const { data: prior, error } = await supabase.from("tenant_bank_setup_attempts").select("stripe_customer_id")
        .eq("tenant_id", tenant_id).eq("user_id", caller.user.id)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      customerId = prior?.stripe_customer_id || null;
    }

    if (existingSaved?.stripe_customer_id || customerId) {
      // Verify the customer still exists and is not deleted in Stripe.
      const verifyRes = await fetch(
        `https://api.stripe.com/v1/customers/${encodeURIComponent(existingSaved?.stripe_customer_id || customerId || "")}`,
        { headers: { Authorization: `Bearer ${stripeSecretKey}` } }
      );
      const existing = await verifyRes.json();
      if (!existing.error && !existing.deleted) {
        customerId = existing.id;
      } else {
        customerId = null;
      }
    }

    if (!customerId) {
      // Idempotency key scoped to tenant_id prevents concurrent requests from creating
      // multiple Stripe Customers for the same tenant. Stripe deduplicates requests
      // sharing the same key within a 24-hour window.
      const idempotencyKey = `create-customer-${tenant_id}`;
      const customerRes = await fetch("https://api.stripe.com/v1/customers", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": idempotencyKey,
        },
        body: new URLSearchParams({
          email: caller.user.email || customer_email || "",
          name: customer_name || "",
          "metadata[tenant_id]": tenant_id,
        }),
      });
      const newCustomer = await customerRes.json();
      if (newCustomer.error) throw new Error(newCustomer.error.message);
      customerId = newCustomer.id;
    }

    const customer = { id: customerId };

    // Create SetupIntent for ACH Direct Debit
    const setupRes = await fetch("https://api.stripe.com/v1/setup_intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        customer: customer.id,
        "payment_method_types[]": "us_bank_account",
        "payment_method_options[us_bank_account][verification_method]": workflow === "resumable" ? "automatic" : "instant",
        "metadata[tenant_id]": tenant_id,
      }),
    });
    const setupIntent = await setupRes.json();
    if (setupIntent.error) throw new Error(setupIntent.error.message);

    if (workflow === "resumable") {
      const { error } = await supabase.from("tenant_bank_setup_attempts").insert({
        stripe_setup_intent_id: setupIntent.id, tenant_id, user_id: caller.user.id, stripe_customer_id: customer.id,
      });
      if (error) throw error;
    }

    return json(req, {
      client_secret: setupIntent.client_secret,
      customer_id: customer.id,
      setup_intent_id: setupIntent.id,
    });

  } catch (err) {
    console.error("Bank setup could not be completed", err?.code || err?.name || "unknown");
    return json(req, { error: "Bank setup is temporarily unavailable. Please try again." }, 400);
  }
});