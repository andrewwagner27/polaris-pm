// Insurance and property tax bills (landlord "Insurance & taxes" page). Pure helpers, unit-tested.
import { parseDollarsToCents } from "./accounting.js";

export const BILL_KINDS = [
  { value: "insurance",    label: "Insurance" },
  { value: "property_tax", label: "Property tax" },
];
export const FREQUENCIES = [
  { value: "annual",     label: "Every year" },
  { value: "semiannual", label: "Every 6 months" },
  { value: "quarterly",  label: "Every 3 months" },
  { value: "monthly",    label: "Every month" },
  { value: "once",       label: "One time" },
];
export const kindLabel = (k) => BILL_KINDS.find((x) => x.value === k)?.label || "Bill";
export const frequencyLabel = (f) => FREQUENCIES.find((x) => x.value === f)?.label || "";

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
export const daysUntil = (today, d) => Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);

// The form → a property_bills row, or { error } in plain words.
export function billRowFromForm(f) {
  if (!f.property_id) return { error: "Choose a property." };
  if (!BILL_KINDS.some((k) => k.value === f.kind)) return { error: "Choose insurance or property tax." };
  const name = (f.name || "").trim();
  if (!name) return { error: "Give it a name, like \"Building insurance\" or \"2027 county tax\"." };
  if (name.length > 120) return { error: "Keep the name under 120 characters." };
  let amount_cents = null;
  if (String(f.amount || "").trim()) {
    amount_cents = parseDollarsToCents(f.amount);
    if (amount_cents == null) return { error: "Enter the amount in dollars, like 2400 or 2400.50." };
  }
  if (!isDate(f.next_due)) return { error: "Enter the next due date." };
  if (!FREQUENCIES.some((x) => x.value === f.frequency)) return { error: "Choose how often it's due." };
  if (f.coverage_ends && !isDate(f.coverage_ends)) return { error: "Enter a valid coverage end date, or leave it blank." };
  const pay_url = (f.pay_url || "").trim();
  if (pay_url && !/^https:\/\/\S+$/.test(pay_url)) return { error: "The payment link must start with https://" };
  return { row: {
    property_id: f.property_id, kind: f.kind, name,
    provider: (f.provider || "").trim() || null, reference: (f.reference || "").trim() || null,
    amount_cents, next_due: f.next_due, frequency: f.frequency,
    coverage_ends: f.kind === "insurance" && f.coverage_ends ? f.coverage_ends : null,
    pay_url: pay_url || null, notes: (f.notes || "").trim() || null,
  } };
}

// How the next due date reads: { text, tone } with tone "red" | "amber" | "muted".
export function dueStatus(bill, today) {
  const d = daysUntil(today, bill.next_due);
  if (d < 0) return { text: `Overdue by ${-d} day${d === -1 ? "" : "s"}`, tone: "red" };
  if (d === 0) return { text: "Due today", tone: "red" };
  if (d <= 7) return { text: `Due in ${d} day${d === 1 ? "" : "s"}`, tone: "red" };
  if (d <= 30) return { text: `Due in ${d} days`, tone: "amber" };
  return { text: `Due ${fmtDate(bill.next_due)}`, tone: "muted" };
}
export function coverageStatus(bill, today) {
  if (bill.kind !== "insurance" || !bill.coverage_ends) return null;
  const d = daysUntil(today, bill.coverage_ends);
  if (d < 0) return { text: `Coverage ended ${fmtDate(bill.coverage_ends)}`, tone: "red" };
  if (d <= 30) return { text: `Coverage ends in ${d} day${d === 1 ? "" : "s"}`, tone: d <= 7 ? "red" : "amber" };
  return { text: `Covered until ${fmtDate(bill.coverage_ends)}`, tone: "muted" };
}
export const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
