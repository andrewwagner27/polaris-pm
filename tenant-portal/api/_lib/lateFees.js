// api/_lib/lateFees.js
// Adds the $50 late fee by itself (daily-recap job), from the 6th of each month. The rules live in the database
// (a2_assess_late_fees): one fee per unpaid rent charge, never twice, and a bank payment still processing is waited
// for. The month's full run happens once, so a missed morning is caught up the next day; later mornings only look
// again at charges that were waiting on a payment. Each person on the lease is e-mailed, and management gets a
// summary. Never throws.
import { escapeHtml, APP_URL } from "../../src/lib/emailSafety.js";
import { householdRecipients } from "./householdRecipients.js";

// Owner decision 2026-12-19: January 2027 rent is the first with automatic fees.
export const LATE_FEES_START = "2027-01-06";
const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const wrap = (lines, link, label) => `<div style="font-family:Helvetica,Arial,sans-serif;max-width:540px;font-size:15px;line-height:1.6;color:#18181B">${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}<p><a href="${link}">${label}</a></p><p style="font-size:12px;color:#52525B">Modus Property Management</p></div>`;

const REVIEW = "deferred: a refused payment needs your decision";
const WAITING = { [REVIEW]: "Their payment was refused and may not be their fault. Decide under Money: more time, or the usual rules.",
  "deferred: more time was given after a payment problem": "You gave them more time to pay.",
  "deferred: online payments are paused": "Online payments are paused. The fee is looked at again the morning after you resume them." };

export function lateFeesDue(now = new Date()) {
  const today = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  return { today, due: today >= LATE_FEES_START && Number(today.slice(8)) >= 6 };
}

export function lateFeeEmail({ name, rentDue, openCents, feeCents, shared }) {
  const lines = [
    `Hi ${String(name || "").trim().split(/\s+/)[0] || "there"},`,
    `Your rent due ${day(rentDue)} has not been paid in full, so a late fee of ${usd(feeCents)} was added to your account today.`,
    `Rent still owed: ${usd(openCents)}. You can pay the rent and the late fee together in Modus.`,
    ...(shared ? ["This is one fee for your whole home, not one for each person."] : []),
    "If you have already paid, or think this is a mistake, please message management in Modus.",
  ];
  return { subject: `A ${usd(feeCents)} late fee was added to your account`, text: [...lines, "", `Pay now: ${APP_URL}/pay`].join("\n"), html: wrap(lines, `${APP_URL}/pay`, "Pay now") };
}

export async function assessLateFees({ db, send, to, now = new Date() }) {
  const { today, due } = lateFeesDue(now);
  if (!due) return { status: "not_due", today };
  const tell = async (subject, lines, key) => {
    try {
      const r = await send({ to, subject, idempotencyKey: key, text: [...lines, "", `${APP_URL}/landlord/financials`].join("\n"), html: wrap(lines, `${APP_URL}/landlord/financials`, "Open Financials") });
      if (!r?.ok) console.error("[late-fees] management e-mail not sent:", r?.error || r?.result);
    } catch (e) { console.error("[late-fees] management e-mail failed:", e?.message || e); }
  };

  let rows;
  try {
    const { data, error } = await db.rpc("a2_assess_late_fees");
    if (error) throw new Error(error.message);
    rows = data || [];
  } catch (e) {
    console.error("[late-fees] failed:", e?.message || e);
    await tell("Action needed: late fees could not be checked", ["Modus could not check for late rent today, so no late fees were added. It will try again tomorrow morning."], `late-fees-failed/${today}`);
    return { status: "failed", today };
  }

  const charged = rows.filter((r) => r.outcome === "late fee charged");
  const waiting = rows.filter((r) => String(r.outcome).startsWith("deferred:"));
  const notTold = [], lines = [];
  for (const r of charged) {
    let told = 0, unit = "", feeCents = 5000;
    try {
      const [{ data: fee }, { data: tenant }] = await Promise.all([
        db.from("tenant_charges").select("amount_cents, lease_id").eq("id", r.fee_charge_id).maybeSingle(),
        db.from("tenants").select("id, name, email, user_id, archived, units(unit_number)").eq("id", r.tenant_id).maybeSingle(),
      ]);
      feeCents = Number(fee?.amount_cents) || feeCents;
      unit = tenant?.units?.unit_number ? `Unit ${tenant.units.unit_number}, ` : "";
      // A shared rent charge belongs to the lease: tell everyone on it. Otherwise only this tenant.
      const { recipients } = fee?.lease_id ? await householdRecipients(db, { leaseId: fee.lease_id, anchor: tenant }) : await householdRecipients(db, { anchor: tenant });
      for (const p of recipients) {
        const m = lateFeeEmail({ name: p.name, rentDue: r.rent_due_date, openCents: Number(r.rent_open_cents), feeCents, shared: recipients.length > 1 });
        const sent = await send({ to: p.email, ...m, idempotencyKey: `late-fee/${r.fee_charge_id}/${p.tenantId}` });
        if (sent?.ok) told++; else notTold.push(`${unit}${p.name || "Tenant"}`);
      }
      if (!recipients.length) notTold.push(`${unit}${r.tenant_name || "Tenant"}`);
    } catch (e) {
      console.error("[late-fees] tenant e-mail failed:", e?.message || e);
      if (!told) notTold.push(`${unit}${r.tenant_name || "Tenant"}`);
    }
    lines.push(`${unit}${r.tenant_name || "Tenant"}: ${usd(feeCents)} added. Rent still owed: ${usd(Number(r.rent_open_cents))}.`);
  }
  if (charged.length || waiting.length) {
    await tell(charged.length ? `Late fees added: ${charged.length}` : waiting.some((r) => r.outcome === REVIEW) ? "Action needed: a late fee is waiting for your decision" : "Late rent: no fees added yet", [
      ...lines,
      ...waiting.map((r) => `${r.tenant_name || "Tenant"}: no fee yet. ${WAITING[r.outcome] || "A bank payment for this rent is still processing."}`),
      ...(notTold.length ? [`Not e-mailed, please tell them yourself: ${notTold.join("; ")}.`] : []),
      ...(charged.length ? ["To waive a fee, open the tenant's ledger in Modus and void it. It will not be added again. A payment made outside Modus counts only once you record it."] : []),
    ], `late-fees/${today}`);
  }
  const out = { status: "ok", today, charged: charged.length, waiting: waiting.length, not_told: notTold.length };
  console.log("[late-fees]", out);
  return out;
}
