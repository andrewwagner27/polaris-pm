// One management conversation per lease (STAGED_20261208000000_lease_households).
// Before that migration is applied the RPCs below don't exist: every helper falls back to the per-tenant thread,
// so the app behaves exactly as it did.

// The signed-in tenant's current lease and the first names of everyone in that household.
// Returns { leaseId: string|null, members: Map<userId, { firstName, isMe, tenantId }> }. Never throws.
export async function loadHousehold(client, tenantId) {
  const none = { leaseId: null, members: new Map() };
  if (!tenantId) return none;
  try {
    const [lease, mates] = await Promise.all([
      client.rpc("my_current_lease", { p_tenant: tenantId }),
      client.rpc("my_lease_members"),
    ]);
    if (lease.error || typeof lease.data !== "string") return none;
    const members = new Map();
    for (const m of Array.isArray(mates.data) ? mates.data : []) {
      if (m?.user_id && m.lease_id === lease.data) members.set(m.user_id, { firstName: m.first_name || "Co-tenant", isMe: !!m.is_me, tenantId: m.tenant_id });
    }
    return { leaseId: lease.data, members };
  } catch {
    return none;
  }
}

// PostgREST filter for the conversation: my own (historical, private) thread plus my household's lease thread(s).
// With the migration, RLS returns only lease messages of leases I'm still a member of (current and, after a
// renewal, earlier ones), so "lease_id is not null" means "my household's".
export function threadFilter(tenantId, leaseId) {
  return leaseId ? `tenant_id.eq.${tenantId},lease_id.not.is.null` : `tenant_id.eq.${tenantId}`;
}

// Who a message is from, as the tenant reads it.
//   "me" | "ai" | "household" (a co-tenant, with their first name) | "management"
export function messageAuthor(message, { myUserId, members }) {
  if (message.sender_id === null || message.agent_name) return { kind: "ai" };
  if (myUserId && message.sender_id === myUserId) return { kind: "me" };
  const mate = members?.get?.(message.sender_id);
  if (mate) return { kind: "household", name: mate.firstName };
  return { kind: "management" };
}

// The management user a tenant writes to, from recent conversation rows ({ sender_id, recipient_id }): the sender of
// a message that is not mine, not a co-tenant's and not the AI's, or the recipient of a message I sent. null if none.
export function managementUserId(rows, { myUserId, members } = {}) {
  for (const m of Array.isArray(rows) ? rows : []) {
    if (m.sender_id && m.sender_id !== myUserId && !members?.has?.(m.sender_id)) return m.sender_id;
    if (m.sender_id && m.recipient_id && !members?.has?.(m.recipient_id) && m.recipient_id !== myUserId) return m.recipient_id;
  }
  return null;
}

// "Ava and Ben" / "Ava, Ben and Cal" — the other people who share this conversation.
export function othersSentence(members) {
  const names = [...(members?.values?.() || [])].filter((m) => !m.isMe).map((m) => m.firstName);
  if (!names.length) return "";
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// Unread messages for the signed-in tenant. Lease messages use each person's own read mark; the legacy thread
// uses the per-message flag. Falls back to the legacy count when the RPC isn't available.
export async function unreadCount(client, { tenantId, userId }) {
  try {
    const r = await client.rpc("my_unread_message_count");
    if (!r.error && Number.isInteger(r.data)) return r.data;
  } catch { /* fall through */ }
  if (!tenantId || !userId) return 0;
  const { count } = await client.from("messages").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("recipient_id", userId).eq("read", false);
  return count || 0;
}

// Mark the conversation read for THIS person only. Returns true on success.
export async function markConversationRead(client, { tenantId, userId, legacyIds = [] }) {
  try {
    const r = await client.rpc("mark_lease_messages_read");
    if (!r.error) return true;
  } catch { /* fall through */ }
  if (!legacyIds.length) return true;
  const { error } = await client.from("messages").update({ read: true })
    .eq("tenant_id", tenantId).eq("recipient_id", userId).in("id", legacyIds);
  return !error;
}

// ── Landlord inbox: one conversation per household ────────────────────────────────────────────────────────
// Same rule as lease_current_for_tenant() in SQL: of a tenant's leases, the newest one that has started; if none
// has started, the earliest upcoming one. rows: [{ tenant_id, lease_id, leases: { start_date, created_at } }].
export function currentLeaseByTenant(rows, today = new Date().toISOString().slice(0, 10)) {
  const best = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r?.tenant_id || !r.lease_id) continue;
    const start = String(r.leases?.start_date || "");
    const started = start && start <= today;
    const cur = best.get(r.tenant_id);
    const better = !cur
      || (started && !cur.started)
      || (started && cur.started && (start > cur.start || (start === cur.start && String(r.leases?.created_at || "") > cur.created)))
      || (!started && !cur.started && start < cur.start);
    if (better) best.set(r.tenant_id, { leaseId: r.lease_id, start, started, created: String(r.leases?.created_at || "") });
  }
  return new Map([...best].map(([t, v]) => [t, v.leaseId]));
}

const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "Tenant";
export function joinNames(names) {
  const n = names.filter(Boolean);
  return n.length <= 1 ? (n[0] || "") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
}

// tenants: the landlord's enriched tenant list. Active tenants on the same current lease become ONE thread
// (id "lease:<id>"); everyone else keeps a thread of their own (id = tenant id). Each thread carries the fields the
// inbox renders (name, initials, unit_number, property_*, user_id, accentColor) plus memberIds, leaseId and
// primaryTenantId (the member a management message is filed under; the database stamps the lease from it).
export function buildHouseholdThreads(tenants, leaseRows, { today } = {}) {
  const current = currentLeaseByTenant(leaseRows, today);
  const byLease = new Map();
  const threads = [];
  for (const t of tenants || []) {
    const leaseId = !t.archived ? current.get(t.id) : null;
    if (!leaseId) { threads.push({ ...t, memberIds: [t.id], members: [t], leaseId: null, primaryTenantId: t.id }); continue; }
    if (!byLease.has(leaseId)) {
      const th = { ...t, id: `lease:${leaseId}`, leaseId, memberIds: [], members: [], primaryTenantId: t.id };
      byLease.set(leaseId, th); threads.push(th);
    }
    const th = byLease.get(leaseId);
    th.memberIds.push(t.id); th.members.push(t);
  }
  for (const th of byLease.values()) {
    th.members.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));   // stable: "Ava, Ben and Cal"
    th.memberIds = th.members.map((m) => m.id);
    const ms = th.members;
    const primary = ms.find((m) => m.user_id) || ms[0];
    th.primaryTenantId = primary.id;
    th.user_id = primary.user_id || null;
    th.name = ms.length > 1 ? joinNames(ms.map((m) => firstName(m.name))) : ms[0].name;
    th.initials = ms.length > 1 ? ms.slice(0, 2).map((m) => firstName(m.name)[0]).join("").toUpperCase() : ms[0].initials;
    th.pendingInvites = ms.filter((m) => !m.user_id).length;
  }
  return threads;
}

// Which thread a message belongs to in the landlord inbox.
export function threadIdForMessage(msg, threads) {
  if (msg.lease_id) {
    const byLease = threads.find((t) => t.leaseId === msg.lease_id);
    if (byLease) return byLease.id;
  }
  const byTenant = threads.find((t) => t.memberIds.includes(msg.tenant_id));
  return byTenant ? byTenant.id : msg.tenant_id;
}

// Past (archived) tenants stay out of the inbox unless they are open, have an unread message, or are searched for.
export function inboxShows(thread, { activeId, unread = 0, search = "" } = {}) {
  return !thread.archived || thread.id === activeId || unread > 0 || search.trim() !== "";
}

// Add or update messages by id, oldest first. A message still being sent ("temp-…") stays last, and a message already
// read is never turned back to unread by a copy fetched earlier.
export function mergeMessages(prev, rows) {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of rows || []) byId.set(m.id, byId.get(m.id)?.read && !m.read ? { ...m, read: true } : m);
  const temp = (m) => String(m.id).startsWith("temp-");
  return [...byId.values()].sort((a, b) => temp(a) - temp(b) || (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0));
}

// The newest message and the number unread by this person, per conversation. messages: oldest first.
export function threadSummaries(messages, threads, userId) {
  const last = {}, unread = {};
  for (const m of messages) {
    const key = threadIdForMessage(m, threads);
    last[key] = m;
    if (userId && m.recipient_id === userId && !m.read) unread[key] = (unread[key] || 0) + 1;
  }
  return { last, unread };
}
