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

// The day money came in. Older records hold a bare date, stored as midnight UTC, which reads as the evening before in Ohio.
export function receivedOn(p) {
  const at = p.paid_at || p.created_at, bare = /^(\d{4})-(\d{2})-(\d{2})[T ]00:00:00(\.0+)?(Z|\+00(:?00)?)?$/.exec(at || "");
  return bare ? new Date(+bare[1], +bare[2] - 1, +bare[3], 12) : new Date(at);
}

// A month's rent from what was billed for it (rent requests), so a payment counts for the month it paid, whatever day it
// arrived. Includes monthly extras such as parking; leaves out late fees, deposits and one-off charges. null when the
// month has no rent bills (before Modus kept them).
const NOT_MONTHLY = /late|deposit|last month|^other$/i;
export function billedRent(requests, month) {
  const rows = (requests || []).filter((r) => r.month === month && !NOT_MONTHLY.test(r.category || ""));
  if (!rows.some((r) => /^rent$/i.test(String(r.category).trim()))) return null;
  const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
  const scheduledCents = sum("amountCents"), processingCents = sum("processingCents"), remaining = sum("openCents") - processingCents;
  const collectedCents = scheduledCents - processingCents - remaining, share = (c) => (scheduledCents ? (c / scheduledCents) * 100 : 0);
  // Rounded down, so 100% means everything is in.
  return { scheduledCents, collectedCents, processingCents, remaining, pct: Math.floor(share(collectedCents + processingCents)), collectedPct: share(collectedCents), processingPct: share(processingCents), partialOnboarding: 0 };
}

// Rent collected this month so far, minus the same point last month. null when last month has no rent on record.
export function rentPace(payments, now) {
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const sum = (y, m, throughDay) => payments.reduce((s, p) => {
    const cat = String(p.category || "").trim().toLowerCase(), d = receivedOn(p);
    return (cat === "" || cat === "rent") && isCollected(p) && d.getFullYear() === y && d.getMonth() === m && d.getDate() <= throughDay ? s + paymentCents(p) : s;
  }, 0);
  if (!sum(last.getFullYear(), last.getMonth(), 31)) return null;
  return sum(now.getFullYear(), now.getMonth(), now.getDate()) - sum(last.getFullYear(), last.getMonth(), now.getDate());
}

// Requests reported in each of the last `weeks` weeks (oldest first) and the average days to close.
export function ticketTrend(tickets, now, weeks = 8) {
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const today = midnight(now), took = [];
  // Whole days, so each week matches the dates shown for it.
  const day = (back) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
  const list = Array.from({ length: weeks }, (_, i) => ({ from: day((weeks - i) * 7 - 1), to: day((weeks - 1 - i) * 7), tickets: [] }));
  for (const t of tickets) {
    const ago = Math.floor(Math.round((today - midnight(new Date(t.created_at))) / DAY) / 7);
    if (ago >= 0 && ago < weeks) list[weeks - 1 - ago].tickets.push(t);
    if (t.status === "resolved" && t.resolved_at) took.push(Math.max(0, new Date(t.resolved_at) - new Date(t.created_at)) / DAY);
  }
  return { weeks: list, counts: list.map((w) => w.tickets.length), avgDays: took.length ? took.reduce((a, b) => a + b, 0) / took.length : null };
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
