// One plain sentence about why rent has or hasn't reached the owner's bank, from stripe-connect-verify (payout_status).
const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
export function payoutSummary(s) {
  const last = s.payouts?.[0];
  if (!s.bank) return { ok: false, message: "This payout account has no bank. A bank added on the main Stripe website belongs to a different account. Open your payout account below and add it there." };
  if (s.needs?.length) return { ok: false, message: "Stripe needs more information before it can pay you. Open your payout account below to see what's missing." };
  if (!s.payouts_enabled) return { ok: false, message: "Stripe has paused payouts. Open your payout account below to see why." };
  if (last?.status === "failed") return { ok: false, message: `The last payout failed${last.failure ? `: ${last.failure}` : "."} Check the bank details in your payout account.` };
  if (s.schedule === "manual" && s.available_cents > 0) return { ok: false, message: "Payouts are set to manual, so Stripe won't send money by itself. Change the schedule in your payout account." };
  if (last && ["pending", "in_transit"].includes(last.status)) {
    const day = last.arrival ? new Date(last.arrival * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : "soon";
    return { ok: true, message: `${usd(last.amount_cents)} is on its way. Expected ${day}.` };
  }
  if (s.available_cents > 0) return { ok: true, message: "Money is ready and will go out with the next scheduled payout." };
  if (s.pending_cents > 0) return { ok: true, message: "Recent rent is still clearing. It will be paid out once Stripe releases it." };
  return { ok: true, message: last?.status === "paid" ? "The last payout was sent. Nothing is waiting." : "Nothing is waiting to be paid out." };
}
