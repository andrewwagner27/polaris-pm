// Screens paint their last-known data immediately, and that data never crosses from one signed-in person to another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearPageState, pageEpoch, peekPageState, writePageState } from "../src/lib/pageState.js";
import { portalStatus, fetchUnfinished, lastUnfinished, unfinishedSetupLabel, bankSetupLabel, linkedBank } from "../src/lib/portalStatus.js";

const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a request that started before sign-out cannot write into the next person's cache", () => {
  clearPageState();
  const before = pageEpoch();
  writePageState("k", "A's data", before);
  assert.equal(peekPageState("k"), "A's data");
  clearPageState();
  assert.equal(peekPageState("k"), undefined);
  writePageState("k", "A's late response", before);
  assert.equal(peekPageState("k"), undefined);
});

test("every cache is emptied when the signed-in user changes, not on a token refresh", () => {
  const src = read("lib/sessionCaches.js");
  assert.match(src, /owner !== undefined && next !== owner\)/);
  for (const f of ["clearPageState()", "clearScopedCache()", "invalidateTenantFinancials(null)"]) assert.ok(src.includes(f), f);
  assert.match(read("main.jsx"), /watchSessionOwner\(supabase\)/);
});

test("useTenant keeps its cache for the same person and drops it for another", () => {
  const src = read("useTenant.js");
  assert.doesNotMatch(src, /if \(session\) \{ clearTenantCache\(\)/);
  assert.match(src, /shownFor && shownFor !== authUser\.id\) \{ clearTenantCache\(\); setTenant\(null\)/);
  assert.match(src, /return userId \? \{ userId, data \} : null/);
});

test("tenant screens share one guard and keep the menu while loading", () => {
  const app = read("App.jsx");
  assert.equal(app.match(/<ProtectedTenantRoute/g).length, 1);
  for (const p of ["/home", "/pay", "/maintenance", "/messages", "/documents", "/wallet", "/account"]) {
    assert.ok(app.indexOf(`path="${p}"`) > app.indexOf("<Route element={<ProtectedTenantRoute/>}>"), `${p} is guarded`);
    assert.ok(app.indexOf(`path="${p}"`) < app.indexOf("{/* Landlord */}"), `${p} is in the tenant group`);
  }
  for (const f of ["AccountScreen.jsx", "ActivityLedger.jsx", "BulletinBoard.jsx"]) assert.match(read(f), /if \(loading\) return <TenantPageLoading\/>;/);
});

test("each portal has one shell that stays mounted; pages only plug into it", () => {
  const app = read("App.jsx");
  assert.match(app, /<TenantShell\/><\/>;/);
  assert.match(app, /<PropertyScopeProvider><LandlordPreload\/><LandlordShell\/><\/PropertyScopeProvider>/);
  assert.match(read("ui/PortalShell.jsx"), /shownPath: tapped \?\? pathname/, "the menu answers a tap right away");
  for (const f of ["TenantLayout.jsx", "LandlordLayout.jsx"]) assert.match(read(f), /return inShell \? children : <Shell/, f);
});

test("opening a screen never waits for a network check of who is signed in", () => {
  for (const f of ["useTenant.js", "TenantLayout.jsx", "LandlordLayout.jsx", "MessagingScreen.jsx", "LandlordMessages.jsx"]) {
    assert.match(read(f), /sessionUser\(\)/, f);
  }
  assert.match(read("ProtectedLandlordRoute.jsx"), /auth\.getUser\(\)/, "the management guard still verifies the account");
});

test("a maintenance comment shows the person who wrote it", () => {
  const src = read("TenantMaintenanceDetail.jsx");
  assert.match(src, /const isMe = !!user && c\.author_id === user\.id;/);
  assert.match(src, /const displayName = c\.author_name \|\| "Property Manager";/);
});

test("people on a shared lease start in the conversation they share", () => {
  const src = read("MessagingScreen.jsx");
  assert.match(src, /usePageState\("t\.msg\.tab", "household"\)/);
  assert.match(src, /const toHousehold = tabs && audience === "household";/);
  assert.match(src, /readingHousehold \? unread\.length : legacyUnread\.length/);
});

test("the phone menu sits below dialogs", () => {
  const nav = Number(/\.l-bottom\{display:grid[^}]*z-index:(\d+)/.exec(read("LandlordLayout.jsx"))[1]);
  assert.ok(nav < 100, "dialogs start at 100");
});

test("opening an invitation isn't 'registered' until setup is finished", async () => {
  clearPageState();
  const t = { id: "t1", user_id: "u1", invite_sent_at: "2026-12-12" };
  assert.equal(portalStatus(t, new Set(["t1"])), "unfinished");
  assert.equal(portalStatus(t, new Set()), "registered");
  assert.equal(portalStatus({ id: "t2", invite_sent_at: "x" }, new Set()), "invited");
  assert.equal(portalStatus({ id: "t3" }), "none");
  await fetchUnfinished({ functions: { invoke: async () => ({ data: { unfinished: ["t1"], stages: { t1: "All set" }, bankStages: { t1: "collection_failed", t2: "verification_pending" } } }) } });
  assert.deepEqual([...lastUnfinished().keys()], ["t1","t2"]);
  assert.equal(unfinishedSetupLabel(lastUnfinished(), "t1"), "Next step: Finish setup");
  assert.equal(bankSetupLabel(lastUnfinished(), "t1"), "Bank connection failed");
  assert.equal(bankSetupLabel(lastUnfinished(), "t2"), "Bank verification pending at last check");
  assert.equal(portalStatus({ id: "t2", user_id: "u2" }, lastUnfinished()), "registered");
  assert.equal(unfinishedSetupLabel(lastUnfinished(), "another-id"), "Setup not finished");
  await fetchUnfinished({ functions: { invoke: async () => ({ error: { message: "down" } }) } });
  assert.deepEqual([...lastUnfinished().keys()], ["t1","t2"], "a failed read keeps the last known answer");
});

test("a linked bank is read from the server, and 'not known' is never shown as 'no bank'", async () => {
  clearPageState();
  const reply = (data) => ({ functions: { invoke: async () => ({ data }) } });
  const t = { id: "t1", user_id: "u1" };
  assert.equal(linkedBank(lastUnfinished(), t), undefined, "nothing loaded yet");
  assert.equal(linkedBank(lastUnfinished(), { id: "t3" }), null, "no login, so no bank");
  const ids = await fetchUnfinished(reply({ unfinished: ["t2"], banks: { t1: { name: "TEST BANK", last4: "6789" }, t2: null } }));
  assert.equal(linkedBank(ids, t).last4, "6789");
  assert.equal(linkedBank(ids, { id: "t2", user_id: "u2" }), null);
  assert.equal(portalStatus(t, ids), "registered"); assert.equal(portalStatus({ id: "t2", user_id: "u2" }, ids), "unfinished");
  assert.equal(linkedBank(await fetchUnfinished(reply({ unfinished: [] })), t), undefined, "an older server says nothing about banks");
  assert.doesNotMatch(read("LandlordTenantDetail.jsx"), /stripe_customer_id/, "that column is never filled in");
});

test("dialogs opened from a ticket or tenant panel appear in front of it", () => {
  const css = read("index.css");
  const drawer = Number(/\.m-drawer \{[^}]*z-index: (\d+)/.exec(css)[1]), scrim = Number(/\.m-scrim \{[^}]*z-index: (\d+)/.exec(css)[1]);
  assert.ok(scrim > 95 && drawer > scrim, "above the menus");
  const layers = ["LandlordMaintenance.jsx", "AssignVendorModal.jsx"].flatMap((f) => [...read(f).matchAll(/inset: ?0,[^}]*?zIndex: ?(\d+)/g)].map((m) => Number(m[1])));
  assert.equal(layers.length, 4, "photo viewer, confirm, request more work, assign vendor");
  for (const z of layers) assert.ok(z > drawer, `dialog ${z} is above the panel ${drawer}`);
});
