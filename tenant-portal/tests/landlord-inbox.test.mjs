// The landlord's Messages screen: no past tenants in the list, and opens on data loaded in the background. Made-up people.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildHouseholdThreads, inboxShows, mergeMessages, threadSummaries } from "../src/lib/leaseConversation.js";
import { registerPreload, runPreloads } from "../src/lib/preload.js";

const tenant = (id, over = {}) => ({ id, name: id, user_id: "u-" + id, initials: "X", unit_number: "1", archived: false, ...over });
const msg = (id, tenant_id, at, over = {}) => ({ id, tenant_id, created_at: `2026-12-0${at}T10:00:00Z`, sender_id: "u-" + tenant_id, recipient_id: "boss", read: false, ...over });
const threads = buildHouseholdThreads([tenant("past", { archived: true }), tenant("ana"), tenant("ben")], [
  { tenant_id: "ana", lease_id: "L", leases: { start_date: "2026-01-01" } }, { tenant_id: "ben", lease_id: "L", leases: { start_date: "2026-01-01" } }]);

test("a past tenant is hidden unless open, unread or searched for", () => {
  const [past, home] = threads;
  assert.equal(inboxShows(past), false);
  assert.equal(inboxShows(past, { activeId: "other", search: "  " }), false);
  for (const o of [{ activeId: "past" }, { unread: 1 }, { search: "pa" }]) assert.equal(inboxShows(past, o), true);
  assert.equal(inboxShows(home), true);
});

test("messages merge by id, oldest first, with sending ones last and read ones staying read", () => {
  const sending = { id: "temp-1", tenant_id: "ana", created_at: "2026-12-01T00:00:00Z" };
  const out = mergeMessages([msg("b", "ana", 2, { read: true }), sending], [msg("c", "ana", 3), msg("b", "ana", 2, { body: "new copy" }), msg("a", "ana", 1)]);
  assert.deepEqual(out.map((m) => m.id), ["a", "b", "c", "temp-1"]);
  assert.equal(out[1].read, true); assert.equal(out[1].body, "new copy"); assert.equal(out[2].read, false);
});

test("a shared lease has one newest message and one unread count", () => {
  const list = [msg("1", "ana", 1, { lease_id: "L" }), msg("2", "ben", 2, { lease_id: "L" }), msg("3", "ana", 3, { lease_id: "L", sender_id: "boss", recipient_id: "u-ana" })];
  const { last, unread } = threadSummaries(list, threads, "boss");
  assert.equal(last["lease:L"].id, "3"); assert.deepEqual(unread, { "lease:L": 2 });
});

test("Messages is loaded in the background, before the heavier screens; broadcasts skip past tenants", async () => {
  const order = [];
  registerPreload("landlord", async () => { order.push("other"); });
  registerPreload("landlord", async () => { order.push("messages"); }, { first: true });
  await runPreloads("landlord", {}, { delay: 0 }).done;
  assert.deepEqual(order, ["messages", "other"]);
  const s = readFileSync(new URL("../src/LandlordMessages.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(s, /registerPreload\("landlord"[\s\S]*?\{ first: true \}\);/);
  assert.match(s, /<BroadcastModal tenants=\{tenants\.filter\(t => !t\.archived\)\} threads=\{threads\.filter\(t => !t\.archived\)\}/);
});
