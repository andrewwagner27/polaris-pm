// api/_lib/rentDueSoon.js
// One e-mail to each tenant 3 days before rent is due (daily-recap job). The amount is what Pay Rent shows
// (a2_pay_rent_internal), so someone who has paid, or whose payment is processing, gets nothing. Never throws.
import { escapeHtml, APP_URL } from "../../src/lib/emailSafety.js";

const DAYS_BEFORE = 3;
const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const dueSoonDate = (now = new Date()) => new Date(now.getTime() + DAYS_BEFORE * 24 * 3600e3).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export async function sendRentDueSoon({ db, send, now = new Date() }) {
  const date = dueSoonDate(now), out = { date, sent: 0, skipped: 0, errors: 0 };
  try {
    const { data: tenants, error } = await db.from("tenants").select("id, name, email").eq("status", "active").eq("archived", false).not("email", "is", null).not("user_id", "is", null);
    if (error) throw new Error(error.message);
    const day = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
    for (const t of tenants || []) {
      try {
        const { data: due, error: dueError } = await db.rpc("a2_pay_rent_internal", { p_tenant: t.id });
        if (dueError) throw new Error(dueError.message);
        const cents = Number(due?.payable_cents) || 0;
        if (!due?.ledger_active || !due.online_available || cents <= 0 || Number(due.pending_cents) > 0 || !(due.rent_lines || []).some((l) => l.due_date === date)) { out.skipped++; continue; }
        const lines = [`Hi ${String(t.name || "").trim().split(/\s+/)[0] || "there"},`, `Your rent of ${usd(cents)} is due ${day}. You can pay now in Modus. Bank payments can take a few business days to clear.`, "If you share your home, only one of you needs to pay."];
        const r = await send({ to: t.email, subject: `Rent of ${usd(cents)} is due ${day}`, idempotencyKey: `rent-due-soon/${date}/${t.id}`,
          text: [...lines, "", `Pay rent: ${APP_URL}/pay`].join("\n"),
          html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;font-size:15px;line-height:1.6;color:#18181B">${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}<p><a href="${APP_URL}/pay">Pay rent</a></p><p style="font-size:12px;color:#52525B">Modus Property Management</p></div>` });
        if (r?.ok) out.sent++; else out.errors++;
      } catch (e) { out.errors++; console.error("[rent-due-soon] tenant skipped:", e?.message || e); }
    }
  } catch (e) { out.errors++; console.error("[rent-due-soon] failed:", e?.message || e); }
  console.log("[rent-due-soon]", out);
  return out;
}
