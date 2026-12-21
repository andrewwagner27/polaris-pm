// Landlord menu clean-up (2026-12-21): six main pages; every other landlord page sits under one of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const layout = read("src/LandlordLayout.jsx");
const nav = /export const NAV = \[\n([\s\S]*?)\n\];/.exec(layout)[1];
const top = [...nav.matchAll(/^  \{ label: "([^"]+)",\s+path: "([^"]+)"/gm)].map((m) => m[1]);
const paths = [...nav.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);

test("the sidebar has six main pages, in daily-use order", () => {
  assert.deepEqual(top, ["Home", "Messages", "Maintenance", "Tenants", "Money", "Settings"]);
});

test("every landlord page in the router is still in the menu (except detail, login and Eviction Watch)", () => {
  const routes = [...read("src/App.jsx").matchAll(/<Route path="(\/landlord[^"]*)"/g)].map((m) => m[1])
    .filter((p) => !p.includes(":") && p !== "/landlord/login" && p !== "/landlord/evictions");
  for (const r of routes) assert.ok(paths.includes(r), `${r} is reachable from the menu`);
  assert.equal(new Set(paths).size, paths.length, "no page listed twice");
});

test("phone bar: Home, Messages, Maintenance, Money, then More with everything else", () => {
  const bottom = /const BOTTOM = \[\n([\s\S]*?)\n\];/.exec(layout)[1];
  assert.deepEqual([...bottom.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Home", "Messages", "Maintenance", "Money"]);
  assert.match(bottom, /badgeKey: "msgs"/, "unread messages show on the Messages tab");
  assert.match(layout, /const SECONDARY = MORE_GROUPS\.flatMap/, "More lists every menu page not on the bar");
});
