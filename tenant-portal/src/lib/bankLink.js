// Linking a bank account with Stripe. A bank counts as linked only when Stripe says the SetupIntent succeeded and
// the account was saved. Closing Stripe's window is not an error: collectBankAccountForSetup resolves normally and
// leaves the SetupIntent at "requires_payment_method", which must never be read as "linked".

const NOT_LINKED = "That bank account wasn't linked. Please try again.";

// → { status: "linked", method } | { status: "cancelled" } | { status: "error", message }
export async function linkBankAccount({ stripe, supabase, tenantId, name = "", email = "" }) {
  const { data, error: fnError } = await supabase.functions.invoke("create-setup-intent", {
    body: { tenant_id: tenantId, customer_email: email, customer_name: name },
  });
  if (fnError || data?.error || !data?.client_secret) {
    return { status: "error", message: data?.error || fnError?.message || "Could not start bank linking. Please try again." };
  }

  const collected = await stripe.collectBankAccountForSetup({
    clientSecret: data.client_secret,
    params: {
      payment_method_type: "us_bank_account",
      payment_method_data: { billing_details: { name, email } },
    },
  });
  if (collected.error) return { status: "error", message: collected.error.message };
  if (collected.setupIntent?.status !== "requires_confirmation") return { status: "cancelled" };

  const { setupIntent: confirmed, error: confirmError } = await stripe.confirmUsBankAccountSetup(data.client_secret);
  if (confirmError) return { status: "error", message: confirmError.message };
  const pm = confirmed?.payment_method;
  const pmId = typeof pm === "string" ? pm : pm?.id;
  if (confirmed?.status !== "succeeded" || !pmId) return { status: "error", message: NOT_LINKED };

  const details = typeof pm === "object" ? pm.us_bank_account : null;
  const method = {
    tenant_id: tenantId,
    stripe_customer_id: data.customer_id,
    stripe_payment_method_id: pmId,
    bank_name: details?.bank_name || "Bank account",
    last4: details?.last4 || "****",
    status: "active",
  };
  const { error: saveError } = await supabase.from("tenant_payment_methods")
    .upsert(method, { onConflict: "stripe_payment_method_id", ignoreDuplicates: false });
  if (saveError) return { status: "error", message: "We couldn't save your bank account. Please try again." };

  // Stripe often returns only the payment method's id: ask the server for the real bank name and last four digits.
  if (!details) {
    const { data: info } = await supabase.functions.invoke("get-payment-method-info", { body: { tenant_id: tenantId, payment_method_id: pmId } });
    if (info?.bank_name) {
      method.bank_name = info.bank_name;
      method.last4 = info.last4 || method.last4;
      await supabase.from("tenant_payment_methods").update({ bank_name: method.bank_name, last4: method.last4 })
        .eq("stripe_payment_method_id", pmId).eq("tenant_id", tenantId);
    }
  }
  return { status: "linked", method };
}
