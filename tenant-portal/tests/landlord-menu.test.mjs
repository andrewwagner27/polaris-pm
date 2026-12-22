// Landlord menu clean-up (2026-12-21) and the slim rail (2026-12-22): eight main pages as icons; every other landlord page sits under one of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const layout = read("src/LandlordLayout.jsx");
const nav = /export const NAV = \[\n([\s\S]*?)\n\];/.exec(layout)[1];
const top = [...nav.matchAll(/^  \{ label: "([^"]+)",\s+path: "([^"]+)"/gm)].map((m) => m[1]);
const paths = [...nav.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);

test("the rail has eight main pages, in daily-use order, each with an icon", () => {
  assert.deepEqual(top, ["Home", "Messages", "Maintenance", "Tenants", "Properties", "Leasing", "Money", "Settings"]);
  assert.equal([...nav.matchAll(/icon: [A-Z]\w+/g)].length, paths.length);
});

const hidden = JSON.parse(/export const HIDDEN_PAGES = (\[[^\]]*\]);/.exec(layout)[1]);
const routes = [...read("src/App.jsx").matchAll(/<Route path="(\/landlord[^"]*)"/g)].map((m) => m[1]);

test("every landlord page in the router is still in the menu (except detail, login, Eviction Watch and hidden pages)", () => {
  const shown = routes.filter((p) => !p.includes(":") && p !== "/landlord/login" && p !== "/landlord/evictions" && !hidden.includes(p));
  for (const r of shown) assert.ok(paths.includes(r), `${r} is reachable from the menu`);
  assert.equal(new Set(paths).size, paths.length, "no page listed twice");
});

test("phone bar: Home, Messages, Maintenance, Money, then More with everything else", () => {
  const bottom = /const BOTTOM = \[\n([\s\S]*?)\n\];/.exec(layout)[1];
  assert.deepEqual([...bottom.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Home", "Messages", "Maintenance", "Money"]);
  assert.match(bottom, /badgeKey: "msgs"/, "unread messages show on the Messages tab");
  assert.match(layout, /const SECONDARY = MORE_GROUPS\.flatMap/, "More lists every menu page not on the bar");
});

test("unused pages are hidden from the menu, the More sheet and the tenant tabs, but still open by address", () => {
  assert.deepEqual(hidden, ["/landlord/applications", "/landlord/inspections", "/landlord/budgets"]);
  for (const p of hidden) {
    assert.ok(!paths.includes(p), `${p} is not in the menu (so not in More either)`);
    assert.ok(routes.includes(p), `${p} still has a route`);
  }
  for (const label of ["Applications", "Inspections", "Budgets"]) assert.doesNotMatch(nav, new RegExp(`label: "${label}"`));
  const detail = read("src/LandlordTenantDetail.jsx");
  assert.doesNotMatch(/const TABS = \[([^\]]*)\]/.exec(detail)[1], /Inspections/, "tenant page has no Inspections tab");
  assert.doesNotMatch(detail, /href="\/landlord\/inspections"/);
});
