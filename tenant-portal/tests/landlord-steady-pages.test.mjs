// Moving between landlord pages must not shift the page or flash a loading state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerPreload, runPreloads } from "../src/lib/preload.js";
import { clearPageState, peekPageState, preloadPage, writePageState } from "../src/lib/pageState.js";

const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("every landlord page takes its left and top edge from the shell", () => {
  assert.match(read("LandlordLayout.jsx"), /\.l-shell \.l-page,\.l-shell \.m-page\{max-width:none;padding:var\(--l-top\) var\(--l-x\)/);
  assert.match(read("LandlordLayout.jsx"), /scrollbar-gutter:stable/);
  for (const f of ["LandlordAgentCenter", "LandlordApplications", "LandlordBills", "LandlordInspection", "LandlordLeasing", "LandlordProperties", "LandlordReports", "LandlordSettings", "FinancialSnapshot", "BudgetVsActual"]) assert.match(read(`${f}.jsx`), /className="l-page"/, f);
  for (const f of ["LandlordFinancials", "LandlordMaintenance", "LandlordTenants"]) assert.match(read(`${f}.jsx`), /className="m-page"/, f);
  for (const f of ["LandlordDashboard", "TenantProfileCards"]) {
    assert.match(read(`${f}.jsx`), /padding:calc\(var\(--l-top\) \/ var\(--z\)\) calc\(var\(--l-x\) \/ var\(--z\)\)/, f);
    assert.doesNotMatch(read(`${f}.jsx`), /max-width:1440px;margin:0 auto/, f);
  }
});

test("every page in the menu is loaded ahead of its first visit", () => {
  for (const f of ["LandlordDashboard", "LandlordMessages", "LandlordMaintenance", "LandlordTenants", "LandlordProperties", "LandlordLeasing", "LandlordFinancials", "LandlordAgentCenter", "FinancialSnapshot", "LandlordReports", "LandlordBills"]) assert.match(read(`${f}.jsx`), /registerPreload\("landlord"/, f);
});

test("a background load fills the page once, and never for the next person", async () => {
  clearPageState();
  await preloadPage("p", async () => ({ rows: [1] }));
  assert.deepEqual([peekPageState("p.rows"), peekPageState("p:loaded")], [[1], true]);
  writePageState("p.rows", [2]);
  await preloadPage("p", async () => assert.fail("already loaded"));
  assert.deepEqual(peekPageState("p.rows"), [2]);
  await preloadPage("failed", async () => null);
  assert.equal(peekPageState("failed:loaded"), undefined, "a failed read is not remembered as an empty page");
  await preloadPage("q", async () => { clearPageState(); return { rows: ["theirs"] }; });
  assert.equal(peekPageState("q.rows"), undefined);
});

test("landlord pages load a few at a time, and a failure doesn't stop the rest", async () => {
  let now = 0, most = 0, ran = 0;
  for (let i = 0; i < 7; i++) registerPreload("landlord", async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; ran++; if (i === 1) throw new Error("down"); });
  await runPreloads("landlord", {}, { delay: 0, lanes: 3 }).done;
  assert.deepEqual([most, ran], [3, 7]);
});

test("Settings stacks on phones instead of scrolling sideways", () => {
  const s = read("LandlordSettings.jsx");
  assert.match(s, /@media \(max-width: 767px\) \{\s+\.set-cols \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.doesNotMatch(s, /<div style=\{\{ display: "grid", gridTemplateColumns: "(200px|1fr) 1fr/, "every field grid can stack");
});
