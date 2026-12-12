// api/_lib/householdRecipients.js
// Who receives a tenant-facing email about something shared at the lease level (a management message, a
// maintenance update): every active member of the lease, one email each (never one email with everyone on it).
//
// Lease = the given lease, or the applicable lease of `anchorTenantId` (lease_current_for_tenant, from
// STAGED_20261208000000_lease_households). Before that migration, or for a tenant on no lease, the household is
// just the anchor tenant — exactly today's behaviour.
// A member is included when not archived, with a valid email and a portal account (user_id) to open the link.
// The anchor tenant (e.g. whoever filed the ticket) is always included if they have a valid email, as today.
// Two records with the same email get one email. No notification preferences are stored anywhere in Modus
// (the Account screen toggles are not persisted), so there is nothing else to filter on.
// Returns { leaseId, recipients: [{ tenantId, name, email, userId }] }. Never throws.
import { isValidEmail } from "../../src/lib/emailSafety.js";

export async function householdRecipients(db, { anchorTenantId = null, leaseId = null, anchor = null } = {}) {
  let lease = leaseId;
  if (!lease && anchorTenantId) {
    try {
      const r = await db.rpc("lease_current_for_tenant", { p_tenant: anchorTenantId });
      if (!r.error && typeof r.data === "string") lease = r.data;
    } catch { /* pre-migration: the anchor alone */ }
  }
  const people = [];
  if (anchor && anchor.id) people.push({ ...anchor, isAnchor: true });
  if (lease) {
    try {
      const { data, error } = await db.from("lease_tenants")
        .select("tenant_id, tenants(id, name, email, user_id, archived)").eq("lease_id", lease);
      if (!error) for (const row of data || []) if (row?.tenants) people.push(row.tenants);
    } catch { /* the anchor alone */ }
  }
  const seenTenant = new Set(), seenEmail = new Set(), recipients = [];
  for (const p of people) {
    if (!p?.id || seenTenant.has(p.id)) continue;
    seenTenant.add(p.id);
    if (p.archived) continue;
    if (!p.isAnchor && !p.user_id) continue;               // invited but no account yet: nothing to open
    if (!isValidEmail(p.email)) continue;
    const key = String(p.email).trim().toLowerCase();
    if (seenEmail.has(key)) continue;
    seenEmail.add(key);
    recipients.push({ tenantId: p.id, name: p.name || null, email: String(p.email).trim(), userId: p.user_id || null });
  }
  return { leaseId: lease, recipients };
}

// Is this signed-in user a member of the household (current lease) of `anchorTenantId`? Used to let a co-tenant
// raise the "tenant replied" alert on a shared ticket they didn't file.
export async function isHouseholdMember(db, { anchorTenantId, userId }) {
  if (!anchorTenantId || !userId) return false;
  try {
    const r = await db.rpc("lease_current_for_tenant", { p_tenant: anchorTenantId });
    if (r.error || typeof r.data !== "string") return false;
    const { data, error } = await db.from("lease_tenants").select("tenants(user_id, archived)").eq("lease_id", r.data);
    if (error) return false;
    return (data || []).some((x) => x?.tenants?.user_id === userId && !x.tenants.archived);
  } catch { return false; }
}
