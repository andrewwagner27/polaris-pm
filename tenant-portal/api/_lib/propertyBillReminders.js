// api/_lib/propertyBillReminders.js
// Insurance and property tax reminders (STAGED_20261223010000_property_bills), from the morning job (daily-recap).
// One e-mail to management listing what needs attention, and a text to the owner (fixed wording, no details) through
// the owner text queue (modus_owner_bill_alert, STAGED_20261223020000_bill_texts):
//   due_30: due in 16-30 days   due_15: due in 8-15 days   due_7: due in 0-7 days   overdue: past due, not marked paid
//   coverage_30 / coverage_15 / coverage_7: an insurance policy's coverage ends in 16-30 / 8-15 / 0-7 days
// Each (bill, date, stage) is sent once: it is claimed in property_bill_reminders before the e-mail goes out and the
// claim is released if the e-mail fails, so the next morning tries again. Before the migration is applied the table
// doesn't exist and this does nothing. Never throws.
import { escapeHtml, APP_URL } from "../../src/lib/emailSafety.js";

const DAY = 24 * 3600e3;
const usd = (cents) => `$${(Number(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const todayNY = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY);

// The reminders a bill needs today: [{ stage, date, days }].
export function remindersFor(bill, today) {
  const out = [];
  const due = daysBetween(today, bill.next_due);
  if (due < 0) out.push({ stage: "overdue", date: bill.next_due, days: due });
  else if (due <= 7) out.push({ stage: "due_7", date: bill.next_due, days: due });
  else if (due <= 15) out.push({ stage: "due_15", date: bill.next_due, days: due });
  else if (due <= 30) out.push({ stage: "due_30", date: bill.next_due, days: due });
  if (bill.kind === "insurance" && bill.coverage_ends) {
    const c = daysBetween(today, bill.coverage_ends);
    if (c >= 0 && c <= 7) out.push({ stage: "coverage_7", date: bill.coverage_ends, days: c });
    else if (c > 7 && c <= 15) out.push({ stage: "coverage_15", date: bill.coverage_ends, days: c });
    else if (c > 15 && c <= 30) out.push({ stage: "coverage_30", date: bill.coverage_ends, days: c });
  }
  return out;
}

const KIND = { insurance: "Insurance", property_tax: "Property tax" };
export function reminderLine(bill, r) {
  const what = `${bill.properties?.name ? `${bill.properties.name}: ` : ""}${bill.name}${bill.provider ? ` (${bill.provider})` : ""}`;
  const amt = bill.amount_cents ? ` ${usd(bill.amount_cents)}` : "";
  if (r.stage === "overdue") return `${KIND[bill.kind]} overdue: ${what}${amt} was due ${fmt(r.date)}. Mark it paid in Modus once paid.`;
  if (r.stage.startsWith("due_"))
    return `${KIND[bill.kind]} due ${r.days === 0 ? "today" : `in ${r.days} day${r.days === 1 ? "" : "s"}`}: ${what}${amt}, due ${fmt(r.date)}.`;
  return `Insurance coverage ends ${r.days === 0 ? "today" : `in ${r.days} day${r.days === 1 ? "" : "s"}`}: ${what}, on ${fmt(r.date)}. Renew it or record the new policy.`;
}

export async function sendPropertyBillReminders({ db, send, to, now = new Date() }) {
  const today = todayNY(now);
  let bills;
  try {
    const { data, error } = await db.from("property_bills")
      .select("id, kind, name, provider, amount_cents, next_due, coverage_ends, properties(name)").is("archived_at", null);
    if (error) {
      if (["42P01", "PGRST205", "PGRST200"].includes(error.code)) return { status: "not_installed" };
      throw new Error(error.message);
    }
    bills = data || [];
  } catch (e) {
    console.error("[property-bills] could not read bills:", e?.message || e);
    return { status: "failed" };
  }

  const claimed = [];
  for (const bill of bills) {
    for (const r of remindersFor(bill, today)) {
      try {
        const { data, error } = await db.from("property_bill_reminders")
          .upsert({ bill_id: bill.id, due_date: r.date, stage: r.stage }, { onConflict: "bill_id,due_date,stage", ignoreDuplicates: true }).select("bill_id");
        if (error) throw new Error(error.message);
        if (Array.isArray(data) && data.length) claimed.push({ bill, r });
      } catch (e) { console.error("[property-bills] claim failed:", e?.message || e); }
    }
  }
  if (!claimed.length) return { status: "nothing_due", today };

  const order = { overdue: 0, due_7: 1, coverage_7: 2, due_15: 3, coverage_15: 4, due_30: 5, coverage_30: 6 };
  claimed.sort((a, b) => order[a.r.stage] - order[b.r.stage] || a.r.days - b.r.days);
  const lines = claimed.map(({ bill, r }) => reminderLine(bill, r));
  const link = `${APP_URL}/landlord/bills`;
  const urgent = claimed.some(({ r }) => r.stage === "overdue" || r.stage === "due_7" || r.stage === "coverage_7");
  const subject = `${urgent ? "Due soon" : "Coming up"}: ${claimed.length} insurance or property tax item${claimed.length === 1 ? "" : "s"}`;
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;font-size:15px;line-height:1.6;color:#18181B">`
    + `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p><a href="${link}">Open Insurance &amp; taxes</a></p>`
    + `<p style="font-size:12px;color:#52525B">Modus Property Management</p></div>`;
  let ok = false;
  try {
    const r = await send({ to, subject, html, text: [...lines, "", link].join("\n"), idempotencyKey: `property-bills/${today}` });
    ok = !!r?.ok;
    if (!ok) console.error("[property-bills] e-mail not sent:", r?.error || r?.result);
  } catch (e) { console.error("[property-bills] e-mail failed:", e?.message || e); }
  if (!ok) {
    for (const { bill, r } of claimed) {
      try { await db.from("property_bill_reminders").delete().eq("bill_id", bill.id).eq("due_date", r.date).eq("stage", r.stage); }
      catch (e) { console.error("[property-bills] release failed:", e?.message || e); }
    }
    return { status: "failed", today };
  }
  // The text says only that something needs attention; the e-mail has the details. Queued once per day.
  let texted = false;
  try {
    const { data, error } = await db.rpc("modus_owner_bill_alert", { p_event: `property-bills/${today}` });
    if (error) { if (!["PGRST202", "42883"].includes(error.code)) console.error("[property-bills] text not queued:", error.message); }
    else texted = data === true;
  } catch (e) { console.error("[property-bills] text not queued:", e?.message || e); }
  return { status: "sent", today, count: claimed.length, texted };
}
