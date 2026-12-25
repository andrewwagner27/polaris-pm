// api/_lib/rentReminder.js
// The reminder on the 5th to everyone whose home still owes rent, one e-mail per person per month (F-06, F-30, F-38).
// Each result is stored in rent_reminder_log. Running the job again writes only to people who weren't reached.
// Anyone who could not be reached is listed for the owner. A home whose payment is still on its way is not reminded.
import { escapeHtml, APP_URL, isValidEmail } from "../../src/lib/emailSafety.js";

const usd = (cents) => `$${(Number(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const WHY = { failed: "the e-mail was refused", unconfirmed: "the e-mail service did not confirm it", no_email: "no valid e-mail address", balance_unknown: "the balance could not be read" };

export function reminderEmail({ name, rentCents, otherCents = 0, shared = false }) {
  const total = usd(rentCents + otherCents), first = String(name || "").trim().split(/\s+/)[0] || "there";
  const lines = [
    `Hi ${first}, ${shared ? "your home's rent" : "your rent"} hasn't been paid in full yet this month.`,
    ...(shared ? ["This is the balance for your whole home, not for each person. If someone else in your home is paying it, you don't need to pay it too."] : []),
    "If rent isn't paid in full by the end of today, the 5th, a $50 late fee is added on the 6th. A bank payment you send today counts as on time while your bank is processing it.",
    "Please pay in Modus. If you have already paid another way or have a question, message management.",
  ];
  const row = (label, value, strong) => `<tr><td style="padding:6px 0;font-size:13px;color:#C4C8D0">${label}</td><td align="right" style="padding:6px 0;font-size:14px;font-weight:600;color:${strong ? "#F08A8A" : "#EDEAE2"}">${value}</td></tr>`;
  const html = `<div style="background:#0A0B0D;padding:32px 20px;font-family:'Helvetica Neue',Arial,sans-serif"><div style="background:#111316;border:1px solid #252930;border-radius:12px;max-width:560px;margin:0 auto">
<div style="padding:24px 28px 18px;border-bottom:1px solid #252930"><p style="margin:0;font-size:11px;font-weight:600;color:#9095A0;letter-spacing:0.16em">MODUS PROPERTY MANAGEMENT</p><h2 style="margin:8px 0 0;font-size:22px;font-weight:400;color:#EDEAE2;font-family:Georgia,serif">Rent reminder</h2></div>
<div style="padding:22px 28px"><p style="color:#EDEAE2;font-size:15px;line-height:1.6;margin:0 0 16px">${escapeHtml(lines[0])}</p>
<table style="width:100%;border-collapse:collapse;background:#181C21;border-radius:8px"><tr><td style="padding:10px 16px"><table style="width:100%;border-collapse:collapse">${otherCents > 0 ? row("Rent", usd(rentCents)) + row("Late fees and other charges", usd(otherCents)) : ""}${row(shared ? "Still due for the home" : "Still due", total, true)}</table></td></tr></table>
${lines.slice(1).map((l) => `<p style="color:#C4C8D0;font-size:14px;line-height:1.6;margin:16px 0 0">${escapeHtml(l)}</p>`).join("")}
<p style="margin:22px 0 0"><a href="${APP_URL}/pay" style="display:inline-block;padding:13px 24px;background:#C9A96E;color:#18181B;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">Pay rent</a></p></div>
<div style="padding:14px 28px;border-top:1px solid #252930"><p style="margin:0;font-size:11px;color:#9095A0">Modus Property Management · Lakewood, OH</p></div></div></div>`;
  return { subject: `Rent reminder: ${total} still due`, html, text: [lines[0], "", `${shared ? "Still due for the home" : "Still due"}: ${total}`, "", ...lines.slice(1), "", `Pay rent: ${APP_URL}/pay`].join("\n") };
}

async function twice(fn, waitMs) {
  let r = await fn();
  if (r.error || !r.data) { await new Promise((ok) => setTimeout(ok, waitMs)); r = await fn(); }
  return r;
}

// More than one person living in the home (current lease).
async function isShared(db, tenantId) {
  try {
    const { data: lease } = await db.rpc("lease_current_for_tenant", { p_tenant: tenantId });
    if (typeof lease !== "string") return false;
    const { data } = await db.from("lease_tenants").select("tenant_id, tenants(archived)").eq("lease_id", lease);
    return (data || []).filter((m) => !m.tenants?.archived).length > 1;
  } catch { return false; }
}

// Returns { sent: [{name, cents}], alreadySent, skipped, confirming, missed: [{name, unit, status, why}] }. Throws only
// when the list of tenants can't be read.
export async function sendRentReminders({ db, send, now = new Date(), waitMs = 500 }) {
  const month = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7);
  const { data: tenants, error } = await twice(() => db.from("tenants").select("id, name, email, units(unit_number)").eq("status", "active").eq("archived", false), waitMs);
  if (error) throw new Error(`tenants could not be read: ${error.message}`);
  const out = { month, sent: [], alreadySent: 0, skipped: 0, confirming: 0, missed: [], held: [] };

  const { data: rows, error: logError } = await db.from("rent_reminder_log").select("tenant_id, status, attempts").eq("month", month);
  if (logError) console.error("[late-rent-reminder] record not available:", logError.message);   // the reminder still goes out
  const earlier = new Map((rows || []).map((r) => [r.tenant_id, r]));

  for (const tenant of tenants || []) {
    if (earlier.get(tenant.id)?.status === "sent") { out.alreadySent++; continue; }
    const store = async (status, extra = {}) => {
      if (logError) return;
      const { error: e } = await db.from("rent_reminder_log").upsert([{ month, tenant_id: tenant.id, status, attempts: (earlier.get(tenant.id)?.attempts || 0) + 1, email_id: null, error: null, updated_at: new Date().toISOString(), ...extra }], { onConflict: "month,tenant_id" });
      if (e) console.error("[late-rent-reminder] result not recorded:", e.message);
    };
    const miss = async (status, extra) => {
      out.missed.push({ name: tenant.name || "Tenant", unit: tenant.units?.unit_number || "?", status, why: WHY[status] });
      await store(status, extra);
    };
    try {
      const { data: due, error: dueError } = await twice(() => db.rpc("a2_pay_rent_internal", { p_tenant: tenant.id }), waitMs);
      if (dueError || !due) { await miss("balance_unknown", { error: String(dueError?.message || "no answer").slice(0, 300) }); continue; }
      const owed = Number(due.payable_cents) || 0;
      if (!due.ledger_active || !due.online_available || owed <= 0) { out.skipped++; continue; }
      const rentCents = owed - (Number(due.unconfirmed_cents) || 0);
      if (rentCents <= 0) { out.confirming++; continue; }
      // Their payment was refused for a reason that may be ours, or online payments are paused: management speaks to them instead.
      const { data: hold, error: holdError } = await db.rpc("rent_reminder_hold", { p_tenant: tenant.id });
      if (holdError) console.error("[late-rent-reminder] hold not checked:", holdError.message);
      else if (typeof hold === "string") { out.held.push({ name: tenant.name || "Tenant", unit: tenant.units?.unit_number || "?", why: hold }); continue; }
      if (!isValidEmail(tenant.email)) { await miss("no_email", { amount_cents: rentCents }); continue; }
      const m = reminderEmail({ name: tenant.name, rentCents, otherCents: Number(due.other_payable_cents) || 0, shared: await isShared(db, tenant.id) });
      const r = await send({ to: tenant.email, ...m, idempotencyKey: `late-rent-reminder/${month}/${tenant.id}` });
      if (r?.ok) { out.sent.push({ name: tenant.name || "Tenant", cents: rentCents }); await store("sent", { amount_cents: rentCents, email_id: r.data?.id ?? null }); }
      else await miss(r?.result === "failed" ? "failed" : "unconfirmed", { amount_cents: rentCents, error: String(r?.error || r?.result || "no answer").slice(0, 300) });
    } catch (e) {
      console.error(`[late-rent-reminder] error for tenant ${tenant.id}:`, e?.message || e);
      await miss("failed", { error: String(e?.message || e).slice(0, 300) });
    }
  }
  return out;
}

// To the owner: who did not get a reminder. The late fee still applies on the 6th, so they need to hear it another way.
export function missedReminderEmail(missed, month) {
  const subject = `Action needed: ${missed.length} rent ${missed.length === 1 ? "reminder was" : "reminders were"} not delivered`;
  const lines = missed.map((m) => `Unit ${m.unit}, ${m.name}: ${m.why}.`);
  const intro = "These tenants may still owe rent and did not get today's reminder. Please contact them today: the $50 late fee is added tomorrow, the 6th.";
  return { subject, key: `reminder-missed/${month}`, text: [intro, "", ...lines, "", APP_URL + "/landlord/financials"].join("\n"),
    html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;font-size:15px;line-height:1.6;color:#18181B"><p>${intro}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p><a href="${APP_URL}/landlord/financials">Open Money</a></p></div>` };
}

// To the owner: who was left out on purpose. Nobody is waived: the rent is still owed.
export function heldReminderEmail(held, month) {
  const subject = `Action needed: ${held.length} rent ${held.length === 1 ? "reminder was" : "reminders were"} held back`;
  const lines = held.map((m) => `Unit ${m.unit}, ${m.name}: ${m.why}.`);
  const intro = "These tenants still owe rent. They were not sent today's reminder, which says to pay online or get a late fee, because that may not be possible or fair. No late fee is added while this is open. Please message them yourself, then decide under Money.";
  return { subject, key: `reminder-held/${month}`, text: [intro, "", ...lines, "", APP_URL + "/landlord/financials"].join("\n"),
    html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;font-size:15px;line-height:1.6;color:#18181B"><p>${intro}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p><a href="${APP_URL}/landlord/financials">Open Money</a></p></div>` };
}
