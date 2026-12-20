// tests/home-rent-card.test.mjs
// Regression: Home's rent card compared balancePresentation(balance).cents, a field that object never had,
// so every tenant with a verified balance (owing or paid up) saw "Balance unavailable"; only a processing
// payment rendered an amount. Reproduced in the browser on the local Auth + API stack
// (tests/db/e2e/cotenant-browser.mjs): both co-tenants of a $1,500 lease saw "Balance unavailable".

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rentCardState, resolveBalance, balancePresentation } from "../src/lib/tenantFinancials.js";

const status = { data: { active: true }, error: null };
const ledger = (cents) => ({ data: [{ seq: 1, balance_cents: cents }], error: null });
const due = (o = {}) => ({ ledger_active: true, pending_cents: 0, payable_cents: 0, ...o });

test("an amount owed with nothing processing is verified_due (the shared $1,500 lease)", () => {
  const balance = resolveBalance({ statusResult: status, ledgerResult: ledger(150000) });
  assert.equal(rentCardState(balance, due({ payable_cents: 150000 })), "verified_due");
  assert.equal(balancePresentation(balance).amountText, "$1,500.00");
});

test("zero and credit balances are paid_up", () => {
  assert.equal(rentCardState(resolveBalance({ statusResult: status, ledgerResult: ledger(0) }), due()), "paid_up");
  assert.equal(rentCardState(resolveBalance({ statusResult: status, ledgerResult: ledger(-2500) }), due()), "paid_up");
});

test("a processing payment wins over the posted balance", () => {
  const balance = resolveBalance({ statusResult: status, ledgerResult: ledger(150000) });
  assert.equal(rentCardState(balance, due({ pending_cents: 150000 })), "processing");
});

test("loading and unavailable never read as $0", () => {
  assert.equal(rentCardState({ state: "loading" }, due()), "loading");
  assert.equal(rentCardState(resolveBalance({ statusResult: status, ledgerResult: ledger(150000) }), undefined), "loading");
  assert.equal(rentCardState({ state: "unavailable", reason: "error" }, due()), "unavailable");
  assert.equal(rentCardState({ state: "unavailable", reason: "no_activity" }, null), "unavailable");
  assert.equal(rentCardState({ state: "available", cents: NaN }, due()), "unavailable");
});

test("a failed a2_pay_rent_due read (null) still shows the verified balance", () => {
  const balance = resolveBalance({ statusResult: status, ledgerResult: ledger(150000) });
  assert.equal(rentCardState(balance, null), "verified_due");
});

test("HomeDashboard derives the card from rentCardState, not from presentation text", () => {
  const src = readFileSync(new URL("../src/HomeDashboard.jsx", import.meta.url), "utf8");
  assert.match(src, /rentCardState\(balance, due\)/);
  assert.doesNotMatch(src, /bal\.cents/);
});

test("rent open for early payment is never shown as paid up", () => {
  const zero = resolveBalance({ statusResult: status, ledgerResult: ledger(0) });
  assert.equal(rentCardState(zero, due({ payable_cents: 147500 })), "open_early");
  assert.equal(rentCardState(zero, due({ payable_cents: 0 })), "paid_up");
  assert.equal(rentCardState(zero, null), "paid_up");
  // Paid early and settled: the credit covers the coming rent, so there is nothing to pay.
  assert.equal(rentCardState(resolveBalance({ statusResult: status, ledgerResult: ledger(-147500) }), due({ payable_cents: 0 })), "paid_up");
  // Paid early and still clearing.
  assert.equal(rentCardState(zero, due({ payable_cents: 0, pending_cents: 147500 })), "processing");
});
