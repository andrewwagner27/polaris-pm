import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/security.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });

  try {
    const { tenant_id, customer_email, customer_name } = await req.json();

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

    if (existingSaved?.stripe_customer_id) {
      // Verify the customer still exists and is not deleted in Stripe.
      const verifyRes = await fetch(
        `https://api.stripe.com/v1/customers/${encodeURIComponent(existingSaved.stripe_customer_id)}`,
        { headers: { Authorization: `Bearer ${stripeSecretKey}` } }
      );
      const existing = await verifyRes.json();
      if (!existing.error && !existing.deleted) {
        customerId = existing.id;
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
          email: customer_email || caller.user.email || "",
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
        "payment_method_options[us_bank_account][verification_method]": "instant",
        "metadata[tenant_id]": tenant_id,
      }),
    });
    const setupIntent = await setupRes.json();
    if (setupIntent.error) throw new Error(setupIntent.error.message);

    return json(req, {
      client_secret: setupIntent.client_secret,
      customer_id: customer.id,
      setup_intent_id: setupIntent.id,
    });

  } catch (err) {
    return json(req, { error: err.message }, 400);
  }
});