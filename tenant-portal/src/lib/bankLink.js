const SETUP_ERROR = "We couldn't check your bank setup. Please try again.";

async function setupRequest(supabase, body) {
  const { data, error } = await supabase.functions.invoke("create-setup-intent", { body });
  if (error || !data || data.error) return { status: "error", message: SETUP_ERROR };
  return data;
}

export function checkBankSetup(supabase, tenantId, intentId) {
  return setupRequest(supabase, { action: "status", tenant_id: tenantId, setup_intent_id: intentId });
}

export async function collectBankSetup({ stripe, supabase, tenantId, name, email }) {
  const setup = await setupRequest(supabase, {
    tenant_id: tenantId, customer_name: name, workflow: "resumable",
  });
  if (!setup.client_secret || !setup.setup_intent_id) return { status: "error", message: SETUP_ERROR };
  if (!email) {
    const { data } = await supabase.auth.getSession();
    email = data?.session?.user?.email;
  }
  const collected = await stripe.collectBankAccountForSetup({
    clientSecret: setup.client_secret,
    params: {
      payment_method_type: "us_bank_account",
      payment_method_data: { billing_details: { name, email } },
    },
  });
  const intent = collected.setupIntent;
  if (!collected.error && intent?.status === "requires_confirmation") {
    return {
      status: "authorize", intentId: setup.setup_intent_id, clientSecret: setup.client_secret,
      last4: intent.payment_method?.us_bank_account?.last4,
    };
  }
  await recordStage(supabase, tenantId, setup.setup_intent_id, collected.error ? "collection_failed" : "collection_closed");
  return collected.error
    ? { status: "error", message: collected.error.message || SETUP_ERROR }
    : { status: "cancelled" };
}

export async function confirmBankSetup({ stripe, supabase, tenantId, intentId, clientSecret }) {
  const { error } = await stripe.confirmUsBankAccountSetup(clientSecret);
  if (error) {
    await recordStage(supabase, tenantId, intentId, "confirmation_failed");
    return { status: "error", message: error.message || SETUP_ERROR };
  }
  const result = await checkBankSetup(supabase, tenantId, intentId);
  if (result.status === "error") return { ...result, status: "check_again", intentId };
  return result.status === "idle" ? { status: "error", message: SETUP_ERROR } : result;
}

async function recordStage(supabase, tenantId, intentId, stage) {
  try {
    await setupRequest(supabase, {
      action: "record_stage", tenant_id: tenantId, setup_intent_id: intentId, stage,
    });
  } catch {
    // A diagnostic failure should not replace the original outcome.
  }
}
