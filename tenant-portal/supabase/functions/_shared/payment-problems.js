// Why a payment was refused, and what the tenant and the owner are told about it. Plain JS, no dependencies: the payment
// endpoint (Deno), the website and the tests use the same code.
//   tenant    the tenant's own bank account; the usual rules apply
//   platform  Modus, its Stripe account or the owner's; the owner reviews it before any automatic late fee
//   unknown   not clear; the owner reviews it too
// The cause is a first reading. The owner's decision is what counts.

// Same list: is_platform_payment_code() in STAGED_20261230000000_payment_problems.sql.
export const PLATFORM_CODES = new Set(["charge_exceeds_source_limit", "charge_exceeds_transaction_limit", "charge_exceeds_weekly_limit", "account_invalid",
  "action_blocked", "anomalous_money_movement_request", "inactive_api_operation_confirmation_required", "api_key_expired", "platform_api_key_expired",
  "secret_key_required", "capability_not_active", "idempotency_key_in_use", "livemode_mismatch", "lock_timeout", "payment_method_not_available",
  "payment_method_unactivated", "platform_account_required", "rate_limit", "testmode_charges_only"]);
export const TENANT_CODES = new Set(["insufficient_funds", "account_closed", "bank_account_closed", "bank_account_frozen", "bank_account_invalid_details", "no_account", "debit_not_authorized",
  "refer_to_customer", "account_number_invalid", "routing_number_invalid", "incorrect_account_details", "incorrect_account_holder_name", "tokenized_account_number_deactivated", "bank_ownership_changed",
  "bank_account_declined", "bank_account_restricted", "bank_account_unusable", "bank_account_unverified", "bank_account_verification_failed", "bank_account_bad_routing_numbers",
  "payment_method_bank_account_blocked", "payment_method_microdeposit_failed", "payment_method_customer_decline", "payment_method_provider_decline",
  "payment_intent_mandate_invalid", "payment_intent_authentication_failure", "bank_not_verified"]);

export function causeOf(code, type = "", status = 0) {
  if (PLATFORM_CODES.has(code)) return "platform";
  if (TENANT_CODES.has(code)) return "tenant";
  // Stripe refusing the request itself, not the bank account: a restricted account, a bad key, too many requests.
  if (!code && (["invalid_request_error", "authentication_error", "permission_error", "rate_limit_error", "api_error"].includes(type) || [401, 403, 429].includes(status) || status >= 500)) return "platform";
  return "unknown";
}
// Stripe's error → { cause, code }
export function classifyRefusal(error, status = 0) {
  const code = error?.decline_code && TENANT_CODES.has(error.decline_code) ? error.decline_code : error?.code || "";
  return { cause: causeOf(code, error?.type, status), code: String(code || error?.type || `stripe_${status || "refused"}`).slice(0, 100) };
}

const TENANT_WORDS = {
  insufficient_funds: "Your bank account doesn't have enough money for this payment.", account_closed: "That bank account is closed.", bank_account_closed: "That bank account is closed.",
  bank_not_verified: "Your bank still needs to verify that account.", bank_account_unverified: "Your bank still needs to verify that account.",
};
// What the tenant reads. told: management's record was saved. Never Stripe's own text.
export function tenantWords(cause, code, told) {
  const still = "Your rent is still due.";
  if (cause === "tenant") return `${TENANT_WORDS[code] || "Your bank account can't be used for this payment."} Nothing was charged. Please check the account or choose a different one. ${still}`;
  const next = told ? "We've told your property manager." : "Please tell your property manager.";
  if (cause === "platform") return `We couldn't take your payment because of a problem on our side, not with your bank. Nothing was charged. ${next} Please try again tomorrow, or message them about another way to pay. ${still}`;
  return `Your payment wasn't accepted and nothing was charged. ${next} Please message them before you try again. ${still}`;
}

const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
// To the owner, once per home per day.
export function problemNotice({ unit, amountCents, cause, code, at = new Date() }) {
  const home = unit ? `Unit ${unit}` : "A home", when = new Date(at).toLocaleString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const subject = `Action needed: ${home}'s ${usd(amountCents)} payment was refused`;
  const lines = [`${home} tried to pay ${usd(amountCents)} on ${when}. It was refused and nothing was charged.`,
    cause === "platform" ? "This looks like a problem with Modus or Stripe, not with the tenant's bank." : "The cause isn't clear.",
    `Reason given: ${String(code).replace(/_/g, " ")}.`,
    "If they tried in time, no late fee is added until you decide in Modus, under Money. The rent is still owed. If several homes are refused, check Stripe and consider pausing online payments."];
  const url = "https://www.getmodusam.com/landlord/financials";
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return { subject, text: [...lines, "", url].join("\n"),
    html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;font-size:15px;line-height:1.6;color:#18181B">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${url}">Open Money</a></p></div>` };
}
