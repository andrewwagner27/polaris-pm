// Tenant-facing emails for things shared at the lease level reach every active member of the household, once each:
// a message from management (management_message) and maintenance updates (ticket_status, landlord_comment).
// The database is faked; the send function records what would have gone to the email provider.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as M from "../api/_lib/maintenanceNotify.js";
import { managementMessage } from "../api/_lib/messageNotify.js";
import { householdRecipients } from "../api/_lib/householdRecipients.js";

const LEASE = "11111111-1111-4111-8111-111111111111";
const TK = "22222222-2222-4222-8222-222222222222", C_PM = "33333333-3333-4333-8333-333333333333";
const MSG = "44444444-4444-4444-8444-444444444444", MSG_PRIVATE = "55555555-5555-4555-8555-555555555555";
const LANDLORD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ava = { id: "t-ava", name: "Ava Three", email: "ava@test.invalid", user_id: "u-ava", archived: false };
const ben = { id: "t-ben", name: "Ben Three", email: "ben@test.invalid", user_id: "u-ben", archived: false };
const cal = { id: "t-cal", name: "Cal Three", email: "cal@test.invalid", user_id: null, archived: false };      // invited, no account yet
const dee = { id: "t-dee", name: "Dee Former", email: "dee@test.invalid", user_id: "u-dee", archived: true };    // moved out
const eve = { id: "t-eve", name: "Eve Three", email: "AVA@test.invalid", user_id: "u-eve", archived: false };    // shares Ava's email

let db, sent, rpcMissing;
function from(table) {
  const rows = (db[table] ||= []); const filters = []; let op = null, payload = null;
  const run = (single) => {
    if (op === "insert") { rows.push({ id: `${table}-${rows.length + 1}`, ...payload }); return { data: null, error: null }; }
    const m = rows.filter((r) => filters.every(([k, v]) => r[k] === v));
    return { data: single ? (m[0] ? structuredClone(m[0]) : null) : m.map((r) => structuredClone(r)), error: null };
  };
  const b = {
    select: () => b, order: () => b, limit: () => b, eq: (k, v) => { filters.push([k, v]); return b; },
    insert: (row) => { op = "insert"; payload = row; return b; },
    maybeSingle: async () => run(true), single: async () => run(true),
    then: (res, rej) => Promise.resolve(run(false)).then(res, rej),
  };
  return b;
}
const fakeDb = () => ({
  from,
  rpc: async (fn, args) => {
    if (rpcMissing) return { data: null, error: { code: "PGRST202", message: "function not found" } };
    if (fn === "lease_current_for_tenant") return { data: db.current[args.p_tenant] ?? null, error: null };
    return { data: null, error: { message: "unexpected rpc" } };
  },
});
const send = async (args) => { sent.push(args); return { ok: true, data: { id: `em_${sent.length}` } }; };
const landlord = { role: "landlord", user: { id: LANDLORD } };
const ev = (fn, caller, body) => fn({ db: fakeDb(), send, env: {}, caller, body, retryDelayMs: 0 });

beforeEach(() => {
  sent = []; rpcMissing = false;
  db = {
    current: { "t-ava": LEASE, "t-ben": LEASE, "t-cal": LEASE },
    lease_tenants: [ava, ben, cal, dee, eve].map((t) => ({ lease_id: LEASE, tenant_id: t.id, tenants: t })),
    maintenance_requests: [{ id: TK, tenant_id: "t-ben", title: "Leaking sink", status: "in_progress", updated_at: "2026-12-07T10:00:00Z", tenants: { ...ben, phone: null }, units: { unit_number: "4", properties: { name: "Clifton Manor" } } }],
    maintenance_comments: [{ id: C_PM, request_id: TK, body: "Plumber booked Thursday.", visible_to_tenant: true, author_type: "landlord" }],
    messages: [
      { id: MSG, sender_id: LANDLORD, tenant_id: "t-ava", lease_id: LEASE, body: "Water off Friday 9–11.", agent_name: null, tenants: { ...ava, units: { unit_number: "4", properties: { name: "Clifton Manor" } } } },
      { id: MSG_PRIVATE, sender_id: LANDLORD, tenant_id: "t-ava", lease_id: null, body: "Only for Ava.", agent_name: null, tenants: { ...ava, units: null } },
    ],
  };
});

describe("household recipients", () => {
  test("active members with an account and a valid email, once per address; archived and not-yet-signed-up members skipped", async () => {
    const r = await householdRecipients(fakeDb(), { leaseId: LEASE });
    assert.deepEqual(r.recipients.map((x) => x.email), ["ava@test.invalid", "ben@test.invalid"]);
  });
  test("before the lease migration: only the anchor (today's behaviour)", async () => {
    rpcMissing = true;
    const r = await householdRecipients(fakeDb(), { anchorTenantId: "t-ben", anchor: ben });
    assert.deepEqual(r.recipients.map((x) => x.email), ["ben@test.invalid"]);
  });
});

describe("management message → every member of the household", () => {
  test("one email per member, with the message and a link to the conversation", async () => {
    const r = await ev(managementMessage, landlord, { message_id: MSG });
    assert.equal(r.status, "sent"); assert.equal(r.recipients, 2);
    assert.deepEqual(sent.map((s) => s.to), [["ava@test.invalid"], ["ben@test.invalid"]], "separate emails, nobody sees another's address");
    for (const s of sent) {
      assert.match(s.html, /Water off Friday/); assert.match(s.html, /href="https:\/\/www\.getmodusam\.com\/messages"/);
      assert.match(s.idempotencyKey, new RegExp(`^management-message:${MSG}:t-(ava|ben):[0-9a-f]{16}$`));
    }
    assert.match(sent[0].html, /Hi Ava Three/); assert.match(sent[1].html, /Hi Ben Three/);
  });
  test("asking again for the same message reuses the same keys (the provider drops the repeat)", async () => {
    await ev(managementMessage, landlord, { message_id: MSG });
    await ev(managementMessage, landlord, { message_id: MSG });
    assert.equal(sent.length, 4);
    assert.deepEqual(sent.slice(0, 2).map((s) => s.idempotencyKey), sent.slice(2).map((s) => s.idempotencyKey));
  });
  test("a message with no lease (private thread) goes only to the tenant it was filed under", async () => {
    await ev(managementMessage, landlord, { message_id: MSG_PRIVATE });
    assert.deepEqual(sent.map((s) => s.to), [["ava@test.invalid"]]);
  });
  test("only management can raise it, only for their own message; AI and tenant messages are never emailed", async () => {
    await assert.rejects(ev(managementMessage, { role: "tenant", user: { id: "u-ava" } }, { message_id: MSG }), (e) => e.status === 403);
    await assert.rejects(ev(managementMessage, { role: "landlord", user: { id: "someone-else" } }, { message_id: MSG }), (e) => e.status === 403);
    db.messages[0].agent_name = "Modus AI Assistant";
    await assert.rejects(ev(managementMessage, landlord, { message_id: MSG }), (e) => e.status === 403);
    await assert.rejects(ev(managementMessage, landlord, { message_id: "nope" }), (e) => e.status === 400);
    assert.equal(sent.length, 0);
  });
});

describe("maintenance updates → every member, not only the filer", () => {
  test("status change: Ava and Ben each get one email with a link to the request", async () => {
    const r = await ev(M.ticketStatus, landlord, { ticket_id: TK });
    assert.equal(r.status, "sent");
    assert.deepEqual(sent.map((s) => s.to[0]).sort(), ["ava@test.invalid", "ben@test.invalid"]);
    for (const s of sent) assert.match(s.html, new RegExp(`href="https://www\\.getmodusam\\.com/maintenance/${TK}"`));
  });
  test("management comment: every member; repeat requests reuse the same per-person keys", async () => {
    await ev(M.landlordComment, landlord, { ticket_id: TK, comment_id: C_PM });
    await ev(M.landlordComment, landlord, { ticket_id: TK, comment_id: C_PM });
    assert.equal(sent.length, 4);
    assert.deepEqual(sent.slice(0, 2).map((s) => s.idempotencyKey), sent.slice(2).map((s) => s.idempotencyKey));
    assert.equal(new Set(sent.map((s) => s.idempotencyKey)).size, 2, "one key per person");
  });
  test("before the lease migration the filer alone is emailed, as today", async () => {
    rpcMissing = true;
    await ev(M.ticketStatus, landlord, { ticket_id: TK });
    assert.deepEqual(sent.map((s) => s.to), [["ben@test.invalid"]]);
  });
  test("a co-tenant's reply on the shared ticket alerts management; a stranger's does not", async () => {
    db.maintenance_comments.push({ id: "66666666-6666-4666-8666-666666666666", request_id: TK, body: "Still dripping", visible_to_tenant: true, author_type: "tenant", author_id: "u-ava" });
    const env = { LANDLORD_EMAIL: "manager@test.invalid" };
    const r = await M.tenantComment({ db: fakeDb(), send, env, caller: { role: "tenant", user: { id: "u-ava" } }, body: { ticket_id: TK, comment_id: "66666666-6666-4666-8666-666666666666" }, retryDelayMs: 0 });
    assert.equal(r.status, "sent"); assert.deepEqual(sent.at(-1).to, ["manager@test.invalid"]);
    await assert.rejects(M.tenantComment({ db: fakeDb(), send, env, caller: { role: "tenant", user: { id: "u-stranger" } }, body: { ticket_id: TK, comment_id: "66666666-6666-4666-8666-666666666666" }, retryDelayMs: 0 }),
      (e) => e.status === 403);
  });
});
