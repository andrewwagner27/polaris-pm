// api/_lib/morningChecks.js
// Lines for the morning e-mail about things Modus leaves to the owner. Only reads. A check that can't be read says so
// (never silence), and nothing here stops the morning job.
const usd = (cents) => ((Number(cents) || 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const unitOf = (u, name) => u ? `Unit ${u}` : (name || "A tenant");

const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };

// Rent that came back, was voided or was added after this month's late-fee check.
async function lateRentWithoutFee(db) {
  return must(await db.rpc("rent_without_late_fee")).map((r) =>
    `${unitOf(r.unit_number, r.tenant_name)}: ${usd(r.open_cents)} of the rent due ${day(r.rent_due_date)} became unpaid after this month's late-fee check, so no late fee was added. To add it, open Money, Advanced, Accounting and press Assess late fees.`);
}

// Rent the bank took back. Stripe takes all of it from Modus; the owner's share stays with the owner until someone reverses it (F-36).
async function ownerShareNotReversed(db, now) {
  const since = new Date(now - 60 * 864e5).toISOString();
  const returns = must(await db.from("payment_returns").select("payment_id, amount_cents, returned_on, payments(stripe_transfer_id, stripe_transfer_cents, stripe_application_fee_cents, tenants(units(unit_number)))").gte("created_at", since));
  const online = returns.filter((r) => r.payments?.stripe_transfer_id);
  if (!online.length) return [];
  const done = new Set(must(await db.from("stripe_fee_events").select("payment_id").eq("kind", "transfer_reversal").in("payment_id", online.map((r) => r.payment_id))).map((x) => x.payment_id));
  return online.filter((r) => !done.has(r.payment_id)).map((r) =>
    `${unitOf(r.payments.tenants?.units?.unit_number)}: the bank took back ${usd(r.amount_cents)} on ${day(r.returned_on)}. Stripe took it from Modus, and the owner still has their share. It has not been reversed.`);
}

async function textsNotSent(db, now) {
  const rows = must(await db.rpc("texts_not_sent", { p_since: new Date(now - 864e5).toISOString() }));
  return rows.filter((r) => Number(r.n) > 0).map((r) => { const n = Number(r.n), one = n === 1;
    return `${n} ${one ? "text" : "texts"} to ${r.audience === "owner" ? "you" : "tenants"} in the last day ${one ? "was" : "were"} not confirmed as sent. Modus never sends an old text late. Check Messages and Maintenance.`; });
}

export async function morningChecks({ db, now = Date.now() }) {
  const checks = [["Rent without a late fee", () => lateRentWithoutFee(db)], ["Returned payments", () => ownerShareNotReversed(db, now)], ["Texts", () => textsNotSent(db, now)]];
  const lines = await Promise.all(checks.map(async ([name, run]) => {
    try { return await run(); } catch (e) { console.error(`[morning-checks] ${name}:`, e?.message || e); return [`${name}: this could not be checked this morning.`]; }
  }));
  return lines.flat();
}
