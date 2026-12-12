// tests/mobile-ux.test.mjs
// Phone usability guarantees that a desktop test run can check statically. (Real iPhone Safari checks are listed in
// docs/launch/december-6-launch-plan.md: keyboard over the composer, camera upload, safe areas.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("viewport allows pinch-zoom (accessibility) and enables safe-area insets for the bottom nav", () => {
  const html = read("index.html");
  // interactive-widget=resizes-content: Android Chrome shrinks the layout (and dvh) for the keyboard, so the composer stays visible.
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1\.0, viewport-fit=cover, interactive-widget=resizes-content" \/>/);
  assert.ok(!/user-scalable=no|maximum-scale=1/.test(html));
  assert.match(read("src/TenantLayout.jsx"), /paddingBottom:"env\(safe-area-inset-bottom\)"/);
});

test("form fields are 16px on phones (no iOS focus zoom) and the chat shell is pinned to the screen", () => {
  const css = read("src/index.css");
  assert.match(css, /@media \(max-width: 767px\) \{\s*input, textarea, select \{ font-size: 16px !important; \}/);
  assert.match(css, /\.m-fit \{ position: fixed; inset: 0; min-height: 0 !important; overflow: hidden; \}/);
});

test("phones: the chat fits between the top bar and the bottom nav, so the composer is visible without scrolling", () => {
  // The shell is pinned to the screen and its column leaves exactly the bottom bar's height (--m-bar-space, also the
  // bar's own height), so the bar never covers the composer and never moves between screens.
  const layout = read("src/TenantLayout.jsx");
  assert.match(layout, /className=\{`t-light t-shell m-app\$\{fit \? " m-fit" : ""\}`\}/);
  assert.match(read("src/index.css"), /\.m-app \{ position: fixed; inset: 0;[^}]*padding-bottom: var\(--m-bar-space\); \}/);
  assert.doesNotMatch(layout, /position: fit/);
  assert.match(read("src/index.css"), /\.m-chat \{ display: flex; flex-direction: column; flex: 1; min-height: 0;/);
});

test("Wallet offers bank linking only when online rent payment is available (pilot: never)", () => {
  const src = read("src/Wallet.jsx");
  assert.match(src, /const \[onlinePay,\s+setOnlinePay\]\s+= useState\(false\);/, "default: not offered");
  assert.match(src, /setOnlinePay\(!dueErr && !!due\?\.ledger_active && due\?\.online_available !== false\);/);
  assert.match(src, /\{!onlinePay \? null : !stripePromise \? \(/);
});

test("chat composer: labelled, send key, stays in view above the keyboard, 44px send button", () => {
  const src = read("src/MessagingScreen.jsx");
  assert.match(src, /className="m-chat"/);
  assert.match(src, /aria-label="Message to Modus Property Management"/);
  assert.match(src, /enterKeyHint="send"/);
  // No scrollIntoView (it scrolled the whole page); the browser keeps the focused field visible, and the history
  // container is the only thing the app scrolls.
  assert.doesNotMatch(src, /scrollIntoView/);
  assert.match(src, /aria-label="Send message"\s+style=\{\{ width:44, height:44,/);
});

test("phones: pages scroll inside the pinned frame, never the browser's page", () => {
  for (const f of ["TenantLayout", "LandlordLayout"]) assert.equal(read(`src/${f}.jsx`).match(/data-page-scroll/g).length, 1, f);
  for (const f of ["BudgetVsActual", "FinancialSnapshot"]) assert.doesNotMatch(read(`src/${f}.jsx`), /window\.scrollTo/, f);
});

test("Back returns to where the page was, even while it is still filling in; a new page opens at its top", async () => {
  const { createScrollMemory } = await import("../src/lib/pageScroll.js");
  const el = { max: 1000, top: 0, get scrollTop() { return this.top; }, set scrollTop(v) { this.top = Math.min(v, this.max); } };
  const queue = [];
  const m = createScrollMemory({ next: (f) => queue.push(f) });
  m.arrive("list", false, el); el.scrollTop = 700; m.save(700);
  m.arrive("detail", false, el);
  assert.equal(el.scrollTop, 0);
  el.max = 100;
  m.arrive("list", true, el);
  assert.equal(el.scrollTop, 100);
  el.max = 1000; queue.shift()();
  assert.equal(el.scrollTop, 700);
  m.arrive("detail", true, el); el.max = 50; m.arrive("list", true, el); m.stop(); el.max = 1000; queue.shift()();
  assert.equal(el.scrollTop, 50, "stops once the person scrolls");
});
