// Who a landlord broadcast reaches, by unit.
//
// The picker lists every unit of the landlord's properties, grouped by property and sorted by unit number the way a
// person counts (2 before 10). A unit with no active (non-archived) tenant is vacant and can't be picked.
// Sending is unchanged: one message per conversation (buildHouseholdThreads), so a shared lease gets ONE message that
// the database shares with every member; each member is emailed once (api/_lib/messageNotify.js) and texted only if
// they agreed to texts (the modus_alerts trigger on messages). This file only decides which conversations get one.

const byUnitNumber = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true, sensitivity: "base" });

const activeIn = (tenants, unitId) => (tenants || []).filter((t) => !t.archived && t.unit_id === unitId);

// units: [{ id, unit_number, property_id }], properties: [{ id, name }], tenants: the inbox's tenant list.
// Returns [{ propertyId, propertyName, units: [{ id, unitNumber, tenantNames, vacant }] }]; properties with no units
// are left out. Units of a property the landlord can't see (none, through RLS) never reach here.
export function unitGroups(units, properties, tenants) {
  const names = new Map((properties || []).map((p) => [p.id, p.name || "Property"]));
  const groups = new Map();
  for (const u of units || []) {
    if (!u?.id) continue;
    if (!groups.has(u.property_id)) groups.set(u.property_id, { propertyId: u.property_id, propertyName: names.get(u.property_id) || "Property", units: [] });
    const people = activeIn(tenants, u.id).map((t) => t.name || "Tenant").sort((a, b) => a.localeCompare(b));
    groups.get(u.property_id).units.push({ id: u.id, unitNumber: u.unit_number ?? "—", tenantNames: people, vacant: people.length === 0 });
  }
  const out = [...groups.values()];
  for (const g of out) g.units.sort((a, b) => byUnitNumber(a.unitNumber, b.unitNumber));
  return out.sort((a, b) => a.propertyName.localeCompare(b.propertyName));
}

// Every unit that can be picked (has an active tenant).
export function occupiedUnitIds(groups) {
  return (groups || []).flatMap((g) => g.units.filter((u) => !u.vacant).map((u) => u.id));
}

// threads: buildHouseholdThreads(tenants, leaseRows). unitIds: the chosen units (vacant ones are ignored).
// Returns
//   conversations: the conversations that get the message (one per lease household, or per tenant with no lease),
//                  each at most once, only with active members, and only if someone in it has a portal account;
//   people:        every active tenant in the chosen units, once each. reached: they have a portal account and
//                  their conversation gets the message; a tenant still on a pending invite is skipped, as before
//                  (no account to open it, and the email goes only to account holders).
export function broadcastAudience(threads, unitIds) {
  const chosen = new Set(unitIds || []);
  const conversations = [], people = [], seenThread = new Set(), seenPerson = new Set();
  for (const th of threads || []) {
    if (th.archived || seenThread.has(th.id)) continue;
    const members = (th.members || [th]).filter((m) => !m.archived && chosen.has(m.unit_id));
    if (!members.length) continue;
    seenThread.add(th.id);
    if (th.user_id) conversations.push(th);
    for (const m of members) {
      if (seenPerson.has(m.id)) continue;
      seenPerson.add(m.id);
      people.push({ id: m.id, name: m.name, unitId: m.unit_id, reached: !!th.user_id && !!m.user_id });
    }
  }
  return { conversations, people };
}

// The rows the broadcast inserts: one per conversation, filed under the member who has signed in (the database
// stamps the lease from it, as a reply in the conversation would).
export function broadcastInserts(conversations, { landlordId, body }) {
  return (conversations || []).filter((th) => th.user_id).map((th) => ({
    sender_id: landlordId, recipient_id: th.user_id, tenant_id: th.primaryTenantId, body,
  }));
}

// "All units" / "Unit 4" / "Units 1, 4 and 7" (for the closed picker).
export function selectionLabel(groups, unitIds, { all } = {}) {
  if (all) return "All units";
  const chosen = new Set(unitIds || []);
  const picked = (groups || []).flatMap((g) => g.units.filter((u) => chosen.has(u.id)).map((u) => ({ g, u })));
  if (!picked.length) return "Choose units";
  const multiProperty = new Set(picked.map((p) => p.g.propertyId)).size > 1;
  const labels = picked.map((p) => (multiProperty ? `${p.g.propertyName} ${p.u.unitNumber}` : String(p.u.unitNumber)));
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  return `${picked.length === 1 ? "Unit" : "Units"} ${list}`;
}
