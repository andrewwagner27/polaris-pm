// tests/tenant-financial-cache.test.mjs
// Regression tests for the module-level financial data cache introduced to fix
// the "balance unavailable" flicker across tenant screens (reported 2026-12-01).
//
// Invariants under test:
//   1. getCachedBalance returns null for wrong tenant (cross-tenant isolation)
//   2. getCachedBalance returns stored data within TTL
//   3. invalidateTenantFinancials clears both balance and rentDue for the tenant
//   4. setCached* ignores error / unavailable states (never overwrites good data)
//   5. Version guard: setCached* with a stale version is a no-op
//   6. Invalidation increments version so in-flight fetches discard their results

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const C = await import("../src/lib/tenantFinancialCache.js");
const {
  getCachedBalance, setCachedBalance, getBalanceVersion,
  getCachedRentDue, setCachedRentDue, getRentDueVersion,
  getCachedLedger,  setCachedLedger,  getLedgerVersion,
  invalidateTenantFinancials,
} = C;

const TENANT_A = "e1084c79-4f07-4311-b2e0-aaf2a8d77560"; // Jaida
const TENANT_B = "7f0bb03d-8f7b-474c-afbb-a53b74662c83"; // Alisia

const GOOD_BAL = { state: "available", cents: 150000 };
const ERR_BAL  = { state: "unavailable", reason: "error" };

describe("tenantFinancialCache: balance isolation", () => {
  test("returns null before any data is set", () => {
    invalidateTenantFinancials(null);
    assert.equal(getCachedBalance(TENANT_A), null);
  });

  test("returns stored balance for correct tenant", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    assert.deepEqual(getCachedBalance(TENANT_A), GOOD_BAL);
  });

  test("returns null for different tenant (cross-tenant isolation)", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    assert.equal(getCachedBalance(TENANT_B), null);
  });

  test("last write wins", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    const updated = { state: "available", cents: 0 };
    setCachedBalance(TENANT_A, updated);
    assert.deepEqual(getCachedBalance(TENANT_A), updated);
  });
});

describe("tenantFinancialCache: error states not cached", () => {
  test("unavailable balance does not overwrite a good cached value", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    // A failed background refresh must not evict the last-known-good value.
    setCachedBalance(TENANT_A, ERR_BAL);
    assert.deepEqual(getCachedBalance(TENANT_A), GOOD_BAL);
  });

  test("null balance is not cached", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, null);
    assert.equal(getCachedBalance(TENANT_A), null);
  });

  test("unavailable rentDue does not overwrite a good cached value", () => {
    invalidateTenantFinancials(null);
    const good = { payable_cents: 0, pending_cents: 150000, ledger_active: true };
    setCachedRentDue(TENANT_A, good);
    setCachedRentDue(TENANT_A, { unavailable: true });
    assert.deepEqual(getCachedRentDue(TENANT_A), good);
  });

  test("error ledger mode does not overwrite a good cached value", () => {
    invalidateTenantFinancials(null);
    const good = { mode: "ledger", balance: GOOD_BAL, rows: [] };
    const err  = { mode: "error",  balance: ERR_BAL,  rows: [] };
    setCachedLedger(TENANT_A, good);
    setCachedLedger(TENANT_A, err);
    assert.deepEqual(getCachedLedger(TENANT_A), good);
  });
});

describe("tenantFinancialCache: version guard (stale-fetch protection)", () => {
  test("setCachedBalance with current version succeeds", () => {
    invalidateTenantFinancials(null);
    const v = getBalanceVersion();
    setCachedBalance(TENANT_A, GOOD_BAL, v);
    assert.deepEqual(getCachedBalance(TENANT_A), GOOD_BAL);
  });

  test("setCachedBalance with stale version is discarded", () => {
    invalidateTenantFinancials(null);
    const staleVersion = getBalanceVersion();
    // Simulate payment success: invalidate bumps the version
    invalidateTenantFinancials(TENANT_A);
    // Background fetch from before the payment completes — must not overwrite
    setCachedBalance(TENANT_A, GOOD_BAL, staleVersion);
    assert.equal(getCachedBalance(TENANT_A), null);
  });

  test("setCachedRentDue with stale version is discarded", () => {
    invalidateTenantFinancials(null);
    const stale = getRentDueVersion();
    invalidateTenantFinancials(TENANT_A);
    const good = { payable_cents: 0, ledger_active: true };
    setCachedRentDue(TENANT_A, good, stale);
    assert.equal(getCachedRentDue(TENANT_A), null);
  });

  test("setCachedLedger with stale version is discarded", () => {
    invalidateTenantFinancials(null);
    const stale = getLedgerVersion();
    invalidateTenantFinancials(TENANT_A);
    const good = { mode: "ledger", balance: GOOD_BAL, rows: [] };
    setCachedLedger(TENANT_A, good, stale);
    assert.equal(getCachedLedger(TENANT_A), null);
  });
});

describe("tenantFinancialCache: invalidation", () => {
  test("invalidateTenantFinancials(tenantId) clears both slots", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    setCachedRentDue(TENANT_A, { payable_cents: 0, ledger_active: true });
    invalidateTenantFinancials(TENANT_A);
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.equal(getCachedRentDue(TENANT_A), null);
  });

  test("invalidateTenantFinancials(null) clears everything", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    setCachedRentDue(TENANT_B, { payable_cents: 0, ledger_active: true });
    invalidateTenantFinancials(null);
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.equal(getCachedRentDue(TENANT_B), null);
  });

  test("invalidating one tenant does not affect another", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, GOOD_BAL);
    setCachedBalance(TENANT_B, GOOD_BAL);
    invalidateTenantFinancials(TENANT_A);
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.deepEqual(getCachedBalance(TENANT_B), GOOD_BAL);
  });

  test("each invalidation increments version", () => {
    invalidateTenantFinancials(null);
    const v0 = getBalanceVersion();
    invalidateTenantFinancials(TENANT_A);
    const v1 = getBalanceVersion();
    assert.ok(v1 > v0, `version should increment: ${v0} → ${v1}`);
  });
});

// Cached tenant profile must not survive a session that ended without signOut(), nor a new sign-in.
import { readFileSync as __rf } from "node:fs";
import { test as __t } from "node:test";
import __a from "node:assert/strict";
__t("tenant profile cache is cleared on SIGNED_OUT and before sign-in", () => {
  const hook = __rf(new URL("../src/useTenant.js", import.meta.url), "utf8");
  const login = __rf(new URL("../src/LoginScreen.jsx", import.meta.url), "utf8");
  __a.match(hook, /event === "SIGNED_OUT"\) \{ clearTenantCache\(\)/);
  __a.match(login, /clearTenantCache\(\);[^\n]*\n\s*const \{ data, error:authError \} = await supabase\.auth\.signInWithPassword/);
});
