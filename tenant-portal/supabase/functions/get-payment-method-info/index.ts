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

    // A PM must be attached to a Stripe Customer to have any ownership claim.
    // Unattached PMs have no tenant association and must never be returned.
    const customerId = pm.customer;
    if (!customerId) {
      return json(req, { error: "Not authorized for this payment method" }, 403);
    }

    // Verify ownership via two independent checks (both are required to pass at
    // least one). The exact-triple DB check catches all PMs saved through the
    // normal link-bank flow. The customer-metadata fallback covers PMs that were
    // just confirmed in the browser and whose DB row was written milliseconds ago
    // (race condition) or whose row was inserted by create-setup-intent.
    // A PM under a customer that belongs to a DIFFERENT tenant must be rejected
    // even if the calling tenant happens to share that customer — checking the
    // exact (tenant_id, customer_id, pm_id) triple prevents any cross-PM leakage.
    const { data: exactMatch } = await supabase
      .from("tenant_payment_methods")
      .select("id")
      .eq("tenant_id", tenant_id)
      .eq("stripe_customer_id", customerId)
      .eq("stripe_payment_method_id", payment_method_id)
      .limit(1)
      .maybeSingle();

    if (!exactMatch) {
      // Fall back to customer metadata for PMs being enrolled right now (the
      // DB row may not yet be committed when this request arrives).
      const custRes = await fetch(
        `https://api.stripe.com/v1/customers/${encodeURIComponent(customerId)}`,
        { headers: { Authorization: `Bearer ${stripeSecretKey}` } }
      );
      const cust = await custRes.json();
      // Reject if the customer is deleted, errored, or belongs to a different tenant.
      if (cust.deleted || cust.error || cust.metadata?.tenant_id !== tenant_id) {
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
