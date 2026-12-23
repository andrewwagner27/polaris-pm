// api/_lib/stripeCompare.js
// Every morning: do Stripe and Modus agree about the last 30 days of rent payments? (F-15, F-39) Only reads, only reports.
// Returns plain lines for the morning e-mail; [] when they agree.
import { stripeGetter } from "../../supabase/functions/_shared/stripe-events.js";

const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const DAY = 864e5;

async function listAll(stripeGet, path) {
  const all = [];
  for (let after = "", page = 0; page < 20; page++) {
    const r = await stripeGet(`${path}&limit=100${after ? `&starting_after=${after}` : ""}`);
    all.push(...(r.data || []));
    if (!r.has_more || !r.data?.length) return all;
    after = r.data.at(-1).id;
  }
  throw new Error("too many Stripe records to compare");
}
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };

// Money that reached the owner's Stripe balance but not their bank, or an account Stripe has restricted. Read-only.
async function ownerAccountProblems({ db, secretKey, fetchImpl = fetch, since }) {
  const lines = [], owners = must(await db.from("landlords").select("stripe_account_id").eq("stripe_onboarded", true)).filter((o) => o.stripe_account_id);
  for (const { stripe_account_id: id } of owners) {
    const get = async (path, headers = {}) => {
      const r = await fetchImpl(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${secretKey}`, ...headers } }), j = await r.json();
      if (!r.ok || j?.error) throw new Error(j?.error?.message || `Stripe ${r.status}`);
      return j;
    };
    const a = await get(`accounts/${encodeURIComponent(id)}`);
    if (!a.charges_enabled || !a.payouts_enabled || a.capabilities?.transfers !== "active") lines.push("The owner's Stripe account is restricted, so rent can't be paid online. Open Settings, Payouts and finish what Stripe asks for.");
    else if (a.requirements?.past_due?.length || a.requirements?.currently_due?.length) lines.push(`Stripe needs more information for the owner's account${a.requirements.current_deadline ? ` by ${new Date(a.requirements.current_deadline * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" })}` : ""}. Open Settings, Payouts.`);
    const payouts = (await get(`payouts?created[gte]=${since}&limit=100`, { "Stripe-Account": id })).data || [];
    // A later payout that worked carries the money of an earlier failed one.
    for (const p of payouts.filter((x) => x.status === "failed" && !payouts.some((y) => y.status === "paid" && y.created > x.created)))
      lines.push(`A ${usd(p.amount)} payout to the owner's bank failed${p.failure_code ? ` (${String(p.failure_code).replace(/_/g, " ")})` : ""}. The money is still in the owner's Stripe balance. Check the bank account in Stripe.`);
  }
  return lines;
}

// Keeps the last result for the Money page, so a missed e-mail doesn't hide a difference.
export async function saveComparison(db, { lines, error }) {
  try {
    const { error: failed } = await db.from("money_check_results").upsert([{ singleton: true, checked_at: new Date().toISOString(), ok: !error, lines }], { onConflict: "singleton" });
    if (failed) throw new Error(failed.message);
  } catch (e) { console.error("[stripe-compare] result not saved:", e?.message || e); }
}

export async function compareWithStripe({ db, secretKey, fetchImpl, now = Date.now() }) {
  if (!secretKey) return { lines: ["Stripe and Modus could not be compared: Stripe is not configured here."], error: true };
  try {
    const stripeGet = stripeGetter(secretKey, fetchImpl), since = Math.floor((now - 30 * DAY) / 1000), lines = [];
    const intents = (await listAll(stripeGet, `payment_intents?created[gte]=${since}`)).filter((p) => p.metadata?.tenant_id);
    const disputes = await listAll(stripeGet, `disputes?created[gte]=${since}`);
    // A day of overlap on the Modus side, so a payment near the edge isn't called missing.
    const rows = must(await db.from("payments").select("id, amount_cents, status, voided_at, stripe_payment_intent_id, created_at, tenants(units(unit_number))").not("stripe_payment_intent_id", "is", null).gte("created_at", new Date(now - 32 * DAY).toISOString()));
    const row = new Map(rows.map((r) => [r.stripe_payment_intent_id, r])), seen = new Set(intents.map((p) => p.id));
    const where = (r, id) => `${r?.tenants?.units?.unit_number ? `Unit ${r.tenants.units.unit_number}: ` : ""}payment ${id}`;

    for (const p of intents) {
      const r = row.get(p.id), sent = ["processing", "succeeded"].includes(p.status);
      if (now / 1000 - p.created < 3600) continue;   // still being recorded
      if (!r) { if (sent) lines.push(`Stripe has a ${usd(p.amount)} payment that is not recorded in Modus (payment ${p.id}).`); continue; }
      const state = String(r.status || "").toLowerCase();
      if (Number(r.amount_cents) !== p.amount) lines.push(`${where(r, p.id)} is ${usd(r.amount_cents)} in Modus and ${usd(p.amount)} at Stripe.`);
      if (p.status === "succeeded" && ["pending", "failed"].includes(state)) lines.push(`${where(r, p.id)} (${usd(p.amount)}) succeeded at Stripe but is ${state} in Modus.`);
      if (!sent && ["pending", "paid"].includes(state) && !r.voided_at) lines.push(`${where(r, p.id)} (${usd(p.amount)}) did not go through at Stripe but is ${state} in Modus.`);
    }
    for (const r of rows) {
      if (!seen.has(r.stripe_payment_intent_id) && new Date(r.created_at).getTime() > now - 29 * DAY) lines.push(`${where(r, r.stripe_payment_intent_id)} (${usd(r.amount_cents)}) is in Modus but not in this Stripe account.`);
    }
    const returns = new Set(must(await db.from("payment_returns").select("stripe_dispute_id").not("stripe_dispute_id", "is", null)).map((x) => x.stripe_dispute_id));
    for (const d of disputes) {
      if (/^warning/.test(d.status || "")) continue;
      if (d.status === "won" && returns.has(d.id)) lines.push(`A returned payment of ${usd(d.amount)} was decided in your favour (dispute ${d.id}), but Modus still shows it as owed. Check it in Stripe before correcting the ledger.`);
      if (d.status !== "won" && !returns.has(d.id)) lines.push(`Stripe took back ${usd(d.amount)} (dispute ${d.id}), and Modus has not recorded it.`);
    }
    lines.push(...await ownerAccountProblems({ db, secretKey, fetchImpl, since }));
    return { lines, compared: intents.length };
  } catch (e) {
    console.error("[stripe-compare] failed:", e?.message || e);
    return { lines: ["Stripe and Modus could not be compared this morning. It will be tried again tomorrow."], error: true };
  }
}
