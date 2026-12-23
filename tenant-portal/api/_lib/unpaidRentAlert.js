// api/_lib/unpaidRentAlert.js
// The monthly "rent still unpaid" email (5th, with the tenant reminders): one email per property to its manager(s)
// and one to the owner. Figures come from the same function that decides what a tenant owes on the Pay page, so this
// never disagrees with it. Includes tenants without an email or online payments, who get no reminder themselves.
// Roommates share one balance, so each unit appears once. Never throws.

import { deliverToManagement } from "./maintenanceNotify.js";
import { ownerAlert } from "./ownerAlert.js";
import { escapeHtml, APP_URL } from "../../src/lib/emailSafety.js";

const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function unpaidRent(db) {
  const { data: tenants, error } = await db.from("tenants").select("id, name, unit_id, units(unit_number, property_id, properties(name))").eq("status", "active").eq("archived", false);
  if (error) throw new Error(error.message || "tenants lookup failed");
  const units = new Map();
  let unchecked = 0;
  for (const t of tenants || []) {
    if (!t.unit_id) continue;
    const { data: due, error: dueErr } = await db.rpc("a2_pay_rent_internal", { p_tenant: t.id });
    if (dueErr || !due) { unchecked++; continue; }
    const cents = (Number(due.payable_cents) || 0) - (Number(due.unconfirmed_cents) || 0);   // a payment being confirmed isn't unpaid
    if (!due.ledger_active || cents <= 0) continue;
    const u = units.get(t.unit_id) || { unit: t.units?.unit_number || "?", propertyId: t.units?.property_id || null, property: t.units?.properties?.name || "", names: [], cents: 0, tenantId: t.id };
    u.names.push(t.name || "Tenant");
    u.cents = Math.max(u.cents, cents);
    units.set(t.unit_id, u);
  }
  return { units: [...units.values()].sort((a, b) => String(a.unit).localeCompare(String(b.unit), undefined, { numeric: true })), unchecked };
}

export function unpaidRentEmail(units, unchecked = 0) {
  const total = units.reduce((s, u) => s + u.cents, 0);
  const subject = units.length ? `Rent unpaid: ${units.length} ${units.length === 1 ? "unit" : "units"}, ${usd(total)}` : "Rent check incomplete";
  const lines = units.map((u) => `Unit ${u.unit}, ${u.names.join(" and ")}: ${usd(u.cents)}`);
  const foot = "Modus has no payment on record for these balances. A payment made outside Modus shows here until it is recorded.";
  const gap = unchecked ? `${unchecked} ${unchecked === 1 ? "tenant" : "tenants"} could not be checked. Look at the Rent page.` : "";
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;font-size:15px;line-height:1.5;color:#1c1f24"><h2 style="font-size:20px">${escapeHtml(subject)}</h2>${lines.length ? `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p>${foot}</p>` : ""}${gap ? `<p>${gap}</p>` : ""}<p><a href="${APP_URL}">Open Modus</a></p></div>`;
  return { subject, html, text: [subject, "", ...lines, "", lines.length ? foot : "", gap, APP_URL].join("\n") };
}

export async function sendUnpaidRentAlert({ db, send, env, month, retryDelayMs }) {
  try {
    const { units, unchecked } = await unpaidRent(db);
    const byProperty = new Map();
    for (const u of units) byProperty.set(u.propertyId, [...(byProperty.get(u.propertyId) || []), u]);
    if (!units.length && unchecked) byProperty.set(null, []);
    if (units.length) await ownerAlert({ db, kind: "owner_unpaid", event: `unpaid-rent:${month}`, tenantId: units[0].tenantId });
    const results = [];
    for (const [propertyId, list] of byProperty) {
      results.push(await deliverToManagement({ db, send, env, propertyId, ownerToo: true, key: `unpaid-rent:${month}:${propertyId || "none"}`, label: "unpaid rent", retryDelayMs, email: unpaidRentEmail(list, unchecked) }));
    }
    return { units: units.length, unchecked, results };
  } catch (e) {
    console.error("[unpaid-rent] alert failed:", e?.message || e);
    return { units: 0, error: "failed" };
  }
}
