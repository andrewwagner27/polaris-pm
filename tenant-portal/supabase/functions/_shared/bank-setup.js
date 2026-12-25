// Saves a bank account once Stripe says it is verified, without the tenant having to reopen Modus (F-32).
// Used by stripe-webhook (setup_intent.succeeded) and by the morning job. The same checks as create-setup-intent: the
// person, customer and Stripe's permission to debit must match the setup Modus started. Reads Stripe; never debits.

export async function finishBankSetup(attempt, { db, stripeGet }) {
  const intent = await stripeGet(`setup_intents/${encodeURIComponent(attempt.stripe_setup_intent_id)}?expand[]=payment_method`);
  if (intent.customer !== attempt.stripe_customer_id || intent.metadata?.tenant_id !== attempt.tenant_id) throw new Error("the bank setup at Stripe belongs to someone else");
  if (intent.status !== "succeeded") return { state: "waiting" };
  const method = intent.payment_method, bank = method?.us_bank_account;
  if (!intent.mandate || method?.type !== "us_bank_account" || method.customer !== attempt.stripe_customer_id || !bank?.bank_name || !/^\d{4}$/.test(bank?.last4 || "")) throw new Error("Stripe did not return verified bank details");
  const { data, error } = await db.rpc("save_verified_tenant_bank", { p_intent: attempt.stripe_setup_intent_id, p_tenant: attempt.tenant_id, p_user: attempt.user_id, p_customer: attempt.stripe_customer_id, p_method: method.id, p_bank: bank.bank_name, p_last4: bank.last4 });
  if (error) throw new Error(`bank could not be saved: ${error.message}`);
  return { state: data ? "saved" : "waiting" };
}

// setup_intent.succeeded. A setup Modus didn't start, or already finished, is ignored.
export async function applySetupEvent(event, { db, stripeGet }) {
  const { data: attempt, error } = await db.from("tenant_bank_setup_attempts").select("*").eq("stripe_setup_intent_id", event.data.object.id).maybeSingle();
  if (error) throw new Error(`bank setup read failed: ${error.message}`);
  if (!attempt || attempt.finalized_at) return { state: "ignored" };
  return finishBankSetup(attempt, { db, stripeGet });
}

// Every unfinished setup of the last 30 days. One that can't be read never stops the others.
export async function finishOpenBankSetups({ db, stripeGet, now = Date.now() }) {
  const out = { checked: 0, saved: 0, failed: 0 };
  const { data, error } = await db.from("tenant_bank_setup_attempts").select("*").is("finalized_at", null).gte("created_at", new Date(now - 30 * 864e5).toISOString());
  if (error) throw new Error(`bank setups could not be read: ${error.message}`);
  for (const a of data || []) {
    out.checked++;
    try { if ((await finishBankSetup(a, { db, stripeGet })).state === "saved") out.saved++; }
    catch (e) { out.failed++; console.error("[bank-setup] check failed:", e?.message || e); }
  }
  return out;
}
