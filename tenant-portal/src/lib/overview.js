// Figures for the landlord Overview's comparisons. Pure; unit-tested in tests/overview.test.mjs.
// Everything comes from records Modus holds. When there isn't enough to compare, the answer is null and nothing is shown.
import { paymentCents, isCollected } from "./accounting.js";

const DAY = 864e5;
export const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

// The page loads 62 days of payments, which always covers this month and the last one: only those can be chosen.
export function monthChoices(now) {
  return [now, new Date(now.getFullYear(), now.getMonth() - 1, 1)].map((d) => ({ key: monthKey(d), label: d.toLocaleDateString("en-US", { month: "long", year: "numeric" }) }));
}
// The date the rent card is about: today, or the last day of the earlier month.
export function viewDate(key, now) {
  return key === monthChoices(now)[1].key ? new Date(now.getFullYear(), now.getMonth(), 0, 12) : now;
}

// Rent collected this month so far, minus the same point last month. null when last month has no rent on record.
export function rentPace(payments, now) {
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const sum = (y, m, throughDay) => payments.reduce((s, p) => {
    const cat = String(p.category || "").trim().toLowerCase(), d = new Date(p.paid_at || p.created_at);
    return (cat === "" || cat === "rent") && isCollected(p) && d.getFullYear() === y && d.getMonth() === m && d.getDate() <= throughDay ? s + paymentCents(p) : s;
  }, 0);
  if (!sum(last.getFullYear(), last.getMonth(), 31)) return null;
  return sum(now.getFullYear(), now.getMonth(), now.getDate()) - sum(last.getFullYear(), last.getMonth(), now.getDate());
}

// Requests reported in each of the last `weeks` weeks (oldest first) and the average days to close.
export function ticketTrend(tickets, now, weeks = 8) {
  const counts = Array(weeks).fill(0), took = [];
  for (const t of tickets) {
    const ago = Math.floor((now - new Date(t.created_at)) / (7 * DAY));
    if (ago >= 0 && ago < weeks) counts[weeks - 1 - ago] += 1;
    if (t.status === "resolved" && t.resolved_at) took.push(Math.max(0, new Date(t.resolved_at) - new Date(t.created_at)) / DAY);
  }
  return { counts, avgDays: took.length ? took.reduce((a, b) => a + b, 0) / took.length : null };
}

// One entry per unit whose lease has an end date ahead (housemates share a lease), soonest first.
export function leaseEnds(tenants, now) {
  const byUnit = new Map();
  for (const t of tenants) {
    if (!t.lease_end || !t.unit_id) continue;
    const days = Math.ceil((new Date(`${t.lease_end}T12:00:00`) - now) / DAY);
    if (days >= 0 && !(byUnit.get(t.unit_id)?.days >= days)) byUnit.set(t.unit_id, { unit: t.units?.unit_number, days });
  }
  return [...byUnit.values()].sort((a, b) => a.days - b.days);
}
