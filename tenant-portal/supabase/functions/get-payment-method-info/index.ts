import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/security.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  try {
    const { tenant_id, payment_method_id } = await req.json();
    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeSecretKey) throw new Error("STRIPE_SECRET_KEY not set");

    const supabase = adminClient();
    const caller = await getCaller(req, supabase);
    if (!caller?.user) return json(req, { error: "Authentication required" }, 401);
    if (!tenant_id || !payment_method_id) return json(req, { error: "tenant_id and payment_method_id required" }, 400);

    const { data: tenant } = await supabase
      .from("tenants").select("user_id").eq("id", tenant_id).maybeSingle();
    if (!tenant || tenant.user_id !== caller.user.id)
      return json(req, { error: "Not authorized" }, 403);

    const pmRes = await fetch(
      `https://api.stripe.com/v1/payment_methods/${encodeURIComponent(payment_method_id)}`,
      { headers: { Authorization: `Bearer ${stripeSecretKey}` } }
    );
    const pm = await pmRes.json();
    if (pm.error) return json(req, { error: "Payment method not found" }, 404);

    // Verify the PM's customer belongs to this tenant.
    const customerId = pm.customer;
    if (customerId) {
      const { data: saved } = await supabase
        .from("tenant_payment_methods")
        .select("id")
        .eq("tenant_id", tenant_id)
        .eq("stripe_customer_id", customerId)
        .limit(1)
        .maybeSingle();
      if (!saved) {
        const custRes = await fetch(
          `https://api.stripe.com/v1/customers/${encodeURIComponent(customerId)}`,
          { headers: { Authorization: `Bearer ${stripeSecretKey}` } }
        );
        const cust = await custRes.json();
        if (cust.metadata?.tenant_id !== tenant_id)
          return json(req, { error: "Not authorized for this payment method" }, 403);
      }
    }

    const bank = pm.us_bank_account || {};
    return json(req, {
      bank_name:            bank.bank_name           || null,
      last4:                bank.last4               || null,
      account_type:         bank.account_type        || null,
      account_holder_type:  bank.account_holder_type || null,
    });
  } catch (err) {
    return json(req, { error: (err as Error).message }, 400);
  }
});
