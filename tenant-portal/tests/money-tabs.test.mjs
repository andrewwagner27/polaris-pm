// Money page clean-up (2026-12-21): everyday tabs first, setup and accounting tools under Advanced.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/LandlordFinancials.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("main tabs are Rent, Payments, Expenses and Advanced", () => {
  assert.match(src, /const TABS = \["requests","payments","expenses","advanced"\];/);
  assert.match(src, /requests:"Rent"/);
  assert.match(src, /advanced:"Advanced"/);
});

test("Scheduled charges and Accounting live under Advanced, and every view still renders", () => {
  assert.match(src, /const ADVANCED_TABS = \["recurring","receivables","collections","owner"\]/);
  assert.match(src, /receivables:"Accounting"/);
  for (const t of ["requests", "payments", "collections", "owner", "receivables", "expenses"]) {
    assert.match(src, new RegExp(`activeTab==="${t}"\\?`), `${t} still has a view`);
  }
  assert.match(src, /<RecurringChargesTab /, "scheduled charges is the fallback view");
});

test("Advanced is highlighted for any of its views and reopens the last one", () => {
  assert.match(src, /const active = tab==="advanced" \? inAdvanced : activeTab===tab;/);
  assert.match(src, /inAdvanced \? activeTab : ADVANCED_TABS\.includes\(lastAdvanced\) \? lastAdvanced : ADVANCED_TABS\[0\]/);
  assert.match(src, /setLastAdvanced\(activeTab\)/);
});

test("alerts still jump straight to the right view", () => {
  assert.match(src, /go: \(\) => setActiveTab\("receivables"\)/);
  assert.match(src, /go: \(\) => setActiveTab\("payments"\)/);
  assert.match(src, /go: \(\) => setActiveTab\("expenses"\)/);
});
