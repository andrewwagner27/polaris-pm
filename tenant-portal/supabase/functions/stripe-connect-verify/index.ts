import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/security.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });

  try {
    const { landlord_id, action } = await req.json();

    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeSecretKey) throw new Error("STRIPE_SECRET_KEY not set");

    const supabase = adminClient();

    // ── Authorization: caller must be the landlord who owns landlord_id ──
    const caller = await getCaller(req, supabase);
    if (!caller?.user || caller.role !== "landlord") {
      return json(req, { error: caller ? "Landlord access required" : "Authentication required" }, caller ? 403 : 401);
    }

    // Use the stored Stripe account, never one supplied by the client
    const { data: landlord } = await supabase
      .from("landlords")
      .select("id, stripe_account_id, auth_user_id")
      .eq("id", landlord_id)
      .maybeSingle();

    if (!landlord || landlord.auth_user_id !== caller.user.id) {
      return json(req, { error: "Not authorized for this landlord account" }, 403);
    }
    if (!landlord.stripe_account_id) throw new Error("No Stripe account on file");

    // Fetch the account directly from Stripe to check if onboarding is complete
    const accountRes = await fetch(`https://api.stripe.com/v1/accounts/${encodeURIComponent(landlord.stripe_account_id)}`, {
      headers: { Authorization: `Bearer ${stripeSecretKey}` },
    });
    const account = await accountRes.json();
    if (account.error) throw new Error(account.error.message);

    // Stripe's own page for this payout account: the bank on file, payouts, and anything Stripe still needs.
    if (action === "payout_link") {
      const linkRes = await fetch(`https://api.stripe.com/v1/accounts/${encodeURIComponent(account.id)}/login_links`, {
        method: "POST", headers: { Authorization: `Bearer ${stripeSecretKey}` },
      });
      const link = await linkRes.json();
      if (!linkRes.ok || !link.url) throw new Error(link.error?.message || "Stripe could not open your payout account");
      return json(req, { url: link.url });
    }
    if (action === "payout_status") {
      const onAccount = { Authorization: `Bearer ${stripeSecretKey}`, "Stripe-Account": account.id };
      const [balance, payouts] = await Promise.all(["balance", "payouts?limit=3"].map(async (path) => {
        const res = await fetch(`https://api.stripe.com/v1/${path}`, { headers: onAccount });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error?.message || "Stripe did not answer");
        return body;
      }));
      const usd = (list: { currency: string; amount: number }[] = []) => list.filter((b) => b.currency === "usd").reduce((sum, b) => sum + b.amount, 0);
      const bank = (account.external_accounts?.data || []).find((b: { default_for_currency?: boolean }) => b.default_for_currency) || account.external_accounts?.data?.[0];
      return json(req, {
        payouts_enabled: account.payouts_enabled === true,
        disabled_reason: account.requirements?.disabled_reason || null,
        needs: [...new Set([...(account.requirements?.past_due || []), ...(account.requirements?.currently_due || [])])],
        bank: bank ? { name: bank.bank_name || null, last4: bank.last4 || null, status: bank.status || null } : null,
        schedule: account.settings?.payouts?.schedule?.interval || null,
        available_cents: usd(balance.available), pending_cents: usd(balance.pending),
        payouts: (payouts.data || []).map((p: Record<string, unknown>) => ({ amount_cents: p.amount, status: p.status, arrival: p.arrival_date, failure: p.failure_message || null })),
      });
    }

    const onboarded = account.details_submitted === true;

    if (onboarded) {
      await supabase
        .from("landlords")
        .update({ stripe_onboarded: true })
        .eq("id", landlord.id);
    }

    return json(req, { onboarded, charges_enabled: account.charges_enabled });

  } catch (err) {
    return json(req, { error: err.message }, 400);
  }
});
