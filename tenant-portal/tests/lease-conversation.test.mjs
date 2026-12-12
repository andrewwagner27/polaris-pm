// Pure helpers behind the household conversation (src/lib/leaseConversation.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { threadFilter, messageAuthor, othersSentence, managementUserId, currentLeaseByTenant, buildHouseholdThreads, threadIdForMessage }
  from "../src/lib/leaseConversation.js";

const members = new Map([["u-ava", { firstName: "Ava", isMe: true, tenantId: "t-ava" }], ["u-ben", { firstName: "Ben", isMe: false, tenantId: "t-ben" }],
  ["u-cal", { firstName: "Cal", isMe: false, tenantId: "t-cal" }]]);

test("threadFilter: own thread only without a lease; own + household lease messages with one", () => {
  assert.equal(threadFilter("t1", null), "tenant_id.eq.t1");
  assert.equal(threadFilter("t1", "L"), "tenant_id.eq.t1,lease_id.not.is.null");
});

test("messageAuthor attributes me, co-tenants by first name, the AI and management", () => {
  const ctx = { myUserId: "u-ava", members };
  assert.deepEqual(messageAuthor({ sender_id: "u-ava" }, ctx), { kind: "me" });
  assert.deepEqual(messageAuthor({ sender_id: "u-ben" }, ctx), { kind: "household", name: "Ben" });
  assert.deepEqual(messageAuthor({ sender_id: null }, ctx), { kind: "ai" });
  assert.deepEqual(messageAuthor({ sender_id: "u-mgr" }, ctx), { kind: "management" });
});

test("othersSentence lists everyone but me", () => {
  assert.equal(othersSentence(members), "Ben and Cal");
  assert.equal(othersSentence(new Map([["u-ava", { firstName: "Ava", isMe: true }]])), "");
});

test("managementUserId: found from a co-tenant's conversation, never a co-tenant or the AI", () => {
  const ctx = { myUserId: "u-ava", members };
  assert.equal(managementUserId([{ sender_id: null, recipient_id: "u-ava" }, { sender_id: "u-ben", recipient_id: "u-mgr" }], ctx), "u-mgr");
  assert.equal(managementUserId([{ sender_id: "u-mgr", recipient_id: "u-ben" }], ctx), "u-mgr");
  assert.equal(managementUserId([{ sender_id: "u-ben", recipient_id: null }, { sender_id: "u-cal", recipient_id: "u-ava" }], ctx), null);
  assert.equal(managementUserId([], ctx), null);
});

test("currentLeaseByTenant: newest started lease, else earliest upcoming (holdover until the next starts)", () => {
  const rows = [
    { tenant_id: "a", lease_id: "old", leases: { start_date: "2025-12-01" } },
    { tenant_id: "a", lease_id: "renewed", leases: { start_date: "2026-12-01" } },
    { tenant_id: "a", lease_id: "future", leases: { start_date: "2027-12-01" } },
    { tenant_id: "b", lease_id: "next", leases: { start_date: "2027-02-01" } },
    { tenant_id: "b", lease_id: "later", leases: { start_date: "2027-06-01" } },
  ];
  const m = currentLeaseByTenant(rows, "2026-12-07");
  assert.equal(m.get("a"), "renewed");
  assert.equal(m.get("b"), "next");
});

test("buildHouseholdThreads: one thread per current lease; archived and lease-less tenants keep their own", () => {
  const tenants = [
    { id: "t-ava", name: "Ava Three", user_id: "u-ava", initials: "AT" }, { id: "t-ben", name: "Ben Three", user_id: "u-ben", initials: "BT" },
    { id: "t-cal", name: "Cal Three", user_id: null, initials: "CT" }, { id: "t-sam", name: "Sam Solo", user_id: "u-sam", initials: "SS" },
    { id: "t-old", name: "Old Tenant", user_id: "u-old", initials: "OT", archived: true }, { id: "t-none", name: "No Lease", user_id: null, initials: "NL" },
  ];
  const leaseRows = [["t-ava", "L4"], ["t-ben", "L4"], ["t-cal", "L4"], ["t-sam", "L2"], ["t-old", "L4"]]
    .map(([tenant_id, lease_id]) => ({ tenant_id, lease_id, leases: { start_date: "2026-01-01" } }));
  const threads = buildHouseholdThreads(tenants, leaseRows, { today: "2026-12-07" });
  assert.deepEqual(threads.map((t) => t.id), ["lease:L4", "lease:L2", "t-old", "t-none"]);
  const h = threads[0];
  assert.equal(h.name, "Ava, Ben and Cal");
  assert.deepEqual(h.memberIds, ["t-ava", "t-ben", "t-cal"]);
  assert.equal(h.primaryTenantId, "t-ava");
  assert.equal(h.pendingInvites, 1);
  assert.equal(threads[1].name, "Sam Solo");
  assert.equal(threadIdForMessage({ lease_id: "L4", tenant_id: "t-ben" }, threads), "lease:L4");
  assert.equal(threadIdForMessage({ lease_id: null, tenant_id: "t-cal" }, threads), "lease:L4", "a pre-migration private message files under the household thread for the landlord");
  assert.equal(threadIdForMessage({ lease_id: "L4", tenant_id: "t-old" }, threads), "lease:L4");
  assert.equal(threadIdForMessage({ lease_id: null, tenant_id: "t-old" }, threads), "t-old");
});
