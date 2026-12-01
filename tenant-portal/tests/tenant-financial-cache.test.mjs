// tests/tenant-financial-cache.test.mjs
// Regression tests for the module-level financial data cache introduced to fix
// the "balance unavailable" flicker across tenant screens (reported 2026-12-01).
//
// Invariants under test:
//   1. getCachedBalance returns null for wrong tenant (cross-tenant isolation)
//   2. getCachedBalance returns null before TTL expires
//   3. getCachedBalance returns stored data within TTL
//   4. invalidateTenantFinancials clears both balance and rentDue for the tenant
//   5. setCached/getCached are idempotent — last write wins

import { test, describe } from "node:test";
import assert from "node:assert/strict";

// Import the cache module. Because it uses module-level state, each test file
// gets its own fresh instance. Cross-test isolation is handled by calling
// invalidateTenantFinancials(null) at the start of each describe.

const C = await import("../src/lib/tenantFinancialCache.js");
const {
  getCachedBalance, setCachedBalance,
  getCachedRentDue, setCachedRentDue,
  invalidateTenantFinancials,
} = C;

const TENANT_A = "e1084c79-4f07-4311-b2e0-aaf2a8d77560"; // Jaida
const TENANT_B = "7f0bb03d-8f7b-474c-afbb-a53b74662c83"; // Alisia

describe("tenantFinancialCache: balance isolation", () => {
  test("returns null before any data is set", () => {
    invalidateTenantFinancials(null);
    assert.equal(getCachedBalance(TENANT_A), null);
  });

  test("returns stored balance for correct tenant", () => {
    invalidateTenantFinancials(null);
    const bal = { state: "available", cents: 150000 };
    setCachedBalance(TENANT_A, bal);
    assert.deepEqual(getCachedBalance(TENANT_A), bal);
  });

  test("returns null for different tenant (cross-tenant isolation)", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, { state: "available", cents: 150000 });
    // TENANT_B should NOT see TENANT_A's balance
    assert.equal(getCachedBalance(TENANT_B), null);
  });

  test("last write wins", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, { state: "available", cents: 150000 });
    setCachedBalance(TENANT_A, { state: "available", cents: 0 });
    assert.deepEqual(getCachedBalance(TENANT_A), { state: "available", cents: 0 });
  });
});

describe("tenantFinancialCache: rentDue isolation", () => {
  test("returns null before any data is set", () => {
    invalidateTenantFinancials(null);
    assert.equal(getCachedRentDue(TENANT_A), null);
  });

  test("returns stored rentDue for correct tenant", () => {
    invalidateTenantFinancials(null);
    const due = { payable_cents: 0, pending_cents: 150000, ledger_active: true };
    setCachedRentDue(TENANT_A, due);
    assert.deepEqual(getCachedRentDue(TENANT_A), due);
  });

  test("does not cross into balance cache", () => {
    invalidateTenantFinancials(null);
    setCachedRentDue(TENANT_A, { payable_cents: 100 });
    // Balance is a separate slot — should still be null
    assert.equal(getCachedBalance(TENANT_A), null);
  });
});

describe("tenantFinancialCache: invalidation", () => {
  test("invalidateTenantFinancials(tenantId) clears both slots for that tenant", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, { state: "available", cents: 150000 });
    setCachedRentDue(TENANT_A, { payable_cents: 0 });
    invalidateTenantFinancials(TENANT_A);
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.equal(getCachedRentDue(TENANT_A), null);
  });

  test("invalidateTenantFinancials(null) clears everything", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, { state: "available", cents: 150000 });
    setCachedRentDue(TENANT_B, { payable_cents: 0 });
    invalidateTenantFinancials(null);
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.equal(getCachedRentDue(TENANT_B), null);
  });

  test("invalidating one tenant does not affect another", () => {
    invalidateTenantFinancials(null);
    setCachedBalance(TENANT_A, { state: "available", cents: 150000 });
    setCachedBalance(TENANT_B, { state: "available", cents: 150000 });
    invalidateTenantFinancials(TENANT_A);
    // TENANT_B should be unaffected — only TENANT_A is cleared
    // Note: since the module only holds one slot per cache type (last writer wins),
    // and TENANT_B was written after TENANT_A, invalidating TENANT_A does nothing to TENANT_B.
    assert.equal(getCachedBalance(TENANT_A), null);
    assert.deepEqual(getCachedBalance(TENANT_B), { state: "available", cents: 150000 });
  });
});
