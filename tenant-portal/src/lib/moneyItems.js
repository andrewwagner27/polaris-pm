// One wording for money that needs a person, used by the Money page and the morning e-mail.
// Rows come from money_items_to_review(). Nothing here moves money or changes a record.
const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (d) => d ? new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" }) : "an unknown date";

const REASONS = {
  insufficient_funds: "not enough money in the account", incorrect_account_details: "wrong or closed account", account_closed: "the account is closed",
  no_account: "the account doesn't exist", bank_account_restricted: "the bank restricted the account", bank_cannot_process: "the bank could not process it",
  debit_not_authorized: "the account holder said it wasn't authorized", bank_ownership_changed: "the account changed owner",
  payment_method_microdeposit_failed: "the bank account could not be verified", canceled: "it was canceled at Stripe",
  // Modus's own Stripe account, not the tenant's bank:
  charge_exceeds_source_limit: "above Modus's Stripe limit", charge_exceeds_transaction_limit: "above Modus's Stripe limit", charge_exceeds_weekly_limit: "above Modus's Stripe limit",
  invalid_request_error: "Stripe refused the request", owner_account_not_ready: "the owner's Stripe account isn't ready", stripe_unavailable: "Stripe could not be reached", modus_error: "a fault in Modus",
  paused: "online payments were paused", no_trace_in_stripe: "Stripe never received it", never_sent: "Modus never sent it", canceled_in_stripe: "it was canceled at Stripe", released_by_owner: "you released it",
  bank_not_verified: "the bank account isn't verified yet",
};
export const reasonText = (code) => code ? REASONS[code] || String(code).replace(/_/g, " ") : "";

const tries = (r) => Number(r.attempts) > 1 ? `, ${r.attempts} attempts` : "";
// → { title, text, action }. text always names the amounts; action is the one next step.
export function describeItem(r) {
  const unit = r.unit_number ? `Unit ${r.unit_number}` : r.tenant_name || "Modus", why = reasonText(r.reason), because = why ? ` (${why})` : "";
  const split = `Owner share ${usd(r.owner_share_cents)}, management fee ${usd(r.fee_cents)}.`;
  switch (r.item) {
    case "owner_share": return Number(r.owner_share_cents) < 0
      ? { title: `${unit}: more was taken back from the owner than was due`, text: `${usd(-r.owner_share_cents)} too much on the ${usd(r.amount_cents)} payment returned on ${day(r.since)}.`, action: "Compare the transfer reversal in Stripe with the returned payment." }
      : { title: `${unit}: the owner still holds ${usd(r.owner_share_cents)} of a returned payment`, text: `The bank took back ${usd(r.amount_cents)} on ${day(r.since)}${because}. Stripe took all of it from Modus. ${split}`, action: "Decide how to recover the owner's share. In Stripe, open the payment and reverse the transfer, or record the owner's repayment under Money, Advanced." };
    case "returned": return { title: `${unit}: ${usd(r.amount_cents)} was returned by the bank`, text: `Returned on ${day(r.since)}${because}. The rent is owed again. ${split}`, action: "Tell the tenant in Modus Messages. They can pay again from a different account, or by check." };
    case "disputed": return { title: `${unit}: ${usd(r.amount_cents)} was disputed at the bank`, text: `Taken back on ${day(r.since)}${because}. Bank disputes of this kind are final. ${split}`, action: "Speak with the tenant before they pay online again. Stripe may block that bank account." };
    case "failed": return { title: `${unit}: a ${usd(r.amount_cents)} payment did not go through`, text: `Sent on ${day(r.since)}${because}. No money was kept, and nothing newer is on its way.`, action: "Ask the tenant in Modus Messages to check their bank and pay again." };
    case "problem_platform": return { title: `${unit}: our side refused a ${usd(r.amount_cents)} payment`, text: `Tried on ${day(r.since)}${because}${tries(r)}. Nothing was charged and the rent is still owed. The tenant's bank isn't the cause.`, action: "If it was our fault, give them more time. If they tried in time, no late fee is added until you decide." };
    case "problem_unknown": return { title: `${unit}: a ${usd(r.amount_cents)} payment was refused and the cause isn't clear`, text: `Tried on ${day(r.since)}${because}${tries(r)}. Nothing was charged and the rent is still owed.`, action: "Check it in Stripe, then decide. If they tried in time, no late fee is added until you do." };
    case "problem_tenant": return { title: `${unit}: the tenant's bank account refused ${usd(r.amount_cents)}`, text: `Tried on ${day(r.since)}${because}${tries(r)}. Nothing was charged and the rent is still owed. The usual late-fee rules apply.`, action: "Ask the tenant in Modus Messages to check their bank or use a different account." };
    case "slow": return { title: `${unit}: ${usd(r.amount_cents)} is still processing after more than 8 days`, text: `Sent on ${day(r.since)}. ${split}`, action: "Open the payment in Stripe. Don't ask the tenant to pay again until Stripe shows it failed." };
    case "split": return { title: `${unit}: the split of a ${usd(r.amount_cents)} payment is not what was expected`, text: `Expected a management fee of ${usd(Math.round(r.amount_cents * 0.05))}. Modus shows a fee of ${usd(r.fee_cents)}.`, action: "Compare the application fee and transfer on this payment in Stripe." };
    case "no_transfer": return { title: `${unit}: no owner transfer is recorded for ${usd(r.amount_cents)}`, text: `The payment cleared on ${day(r.since)}. ${split}`, action: "Open the payment in Stripe and check that its transfer to the owner exists." };
    case "return_rejected": return { title: `${unit}: Stripe reported a return Modus could not record`, text: `${usd(r.amount_cents)} on ${day(r.since)}. Modus still shows the payment as paid.`, action: "Check the payment in Stripe before relying on this home's balance." };
    case "return_undone": return { title: `${unit}: the bank gave back a ${usd(r.amount_cents)} payment`, text: `On ${day(r.since)} a returned payment was decided in your favor. Modus counts it as paid again.${Number(r.owner_share_cents) > 0 ? ` The owner had already returned ${usd(r.owner_share_cents)}, which is theirs again.` : ""}`, action: `${Number(r.owner_share_cents) > 0 ? "Send the owner's share back in Stripe. " : ""}Check whether the tenant paid that rent a second time, or got a late fee for it.` };
    case "amount_differs": return { title: `${unit}: Stripe collected ${usd(r.amount_cents)}, not ${usd(r.reason)}`, text: `Cleared on ${day(r.since)}. Modus now counts what Stripe collected.`, action: "Compare this payment in Stripe with the home's balance." };
    case "late_fee": return { title: `${unit}: ${usd(r.amount_cents)} of rent became unpaid after the month's late-fee check`, text: `No late fee was added to the rent due ${day(r.since)}.`, action: "Decide whether the lease calls for a fee. To add it: Money, Advanced, Accounting, Assess late fees." };
    case "books": return { title: `${r.amount_cents} ${Number(r.amount_cents) === 1 ? "record" : "records"} could not be posted to the books`, text: `First seen on ${day(r.since)}.`, action: "Open Money, Advanced, Accounting." };
    default: return { title: `${unit}: ${usd(r.amount_cents)} needs a look`, text: `Since ${day(r.since)}.`, action: "Open Money." };
  }
}
export const itemLine = (r) => { const d = describeItem(r); return `${d.title}. ${d.text} What to do: ${d.action}`; };
export const itemKey = (r) => `${r.item}:${r.problem_id || r.payment_id || r.unit_number || ""}:${r.since || ""}`;
