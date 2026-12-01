// tests/co-tenant-dedup.test.mjs
// Regression tests for co-tenant financial deduplication (WS1, 2026-12-01).
//
// Problem solved: when two tenants share a lease (co-tenants), a2_tenant_balances returns one row
// per tenant with the SAME balance_cents. The old code counted both as separate "owes" tenants,
// producing two "Balance due" alerts and an inflated "owing" count.
//
// Fix: fetchLandlordBalances tracks seenLeases and marks the second occurrence of a lease_id
// as a co-tenant (coTenantIds Set). buildAttention and the owing count skip coTenantIds.
// When a pending ACH covers the full balance, buildAttention shows "Payment processing" (severity 2)
// instead of "Balance due" (severity 1).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildAttention } from "../src/lib/attention.js";
import { rentStanding, effectiveStanding } from "../src/lib/tenantFinancials.js";

const LEASE_A = "lease-a-unit12";
const TENANT_JAIDA  = "tenant-jaida";
const TENANT_ALISIA = "tenant-alisia";
const UNIT_12       = "unit-12-id";

// Simulates what fetchLandlordBalances returns after the co-tenant fix.
function makeBalances({ jaidaCents = 150000, alisaCents = 150000 } = {}) {
  const byTenant = new Map([
    [TENANT_JAIDA,  jaidaCents],
    [TENANT_ALISIA, alisaCents],
  ]);
  const coTenantIds = new Set([TENANT_ALISIA]); // Alisia is secondary co-tenant on LEASE_A
  const leaseByTenant = new Map([
    [TENANT_JAIDA,  LEASE_A],
    [TENANT_ALISIA, LEASE_A],
  ]);
  return { mode: "ledger", byTenant, coTenantIds, leaseByTenant };
}

function makeTenants() {
  return [
    { id: TENANT_JAIDA,  name: "Jaida",  unit_id: UNIT_12, archived: false, units: { unit_number: "12" } },
    { id: TENANT_ALISIA, name: "Alisia", unit_id: UNIT_12, archived: false, units: { unit_number: "12" } },
  ];
}

describe("co-tenant dedup: buildAttention", () => {
  test("produces exactly ONE finance alert for a co-tenant lease (not two)", () => {
    const balances = makeBalances();
    const attention = buildAttention({ tenants: makeTenants(), balances });
    const financeAlerts = attention.filter((a) => a.kind === "finance");
    assert.equal(financeAlerts.length, 1,
      `Expected 1 finance alert for Unit 12, got ${financeAlerts.length}: ${JSON.stringify(financeAlerts.map(a => a.title))}`);
  });

  test("the single alert is for the PRIMARY co-tenant (Jaida), not the secondary (Alisia)", () => {
    const balances = makeBalances();
    const attention = buildAttention({ tenants: makeTenants(), balances });
    const finAlert = attention.find((a) => a.kind === "finance");
    assert.ok(finAlert?.title?.includes("Jaida"), `Expected Jaida in alert title, got: ${finAlert?.title}`);
    assert.ok(!finAlert?.title?.includes("Alisia"), `Alisia must not appear in alert title`);
  });

  test("shows 'Balance due' (severity 1) when no pending payment covers the balance", () => {
    const balances = makeBalances();
    const attention = buildAttention({ tenants: makeTenants(), balances });
    const finAlert = attention.find((a) => a.kind === "finance");
    assert.equal(finAlert?.severity, 1, "No pending → severity 1 (Balance due)");
    assert.ok(finAlert?.title?.startsWith("Balance due:"), `Expected 'Balance due:' prefix, got: ${finAlert?.title}`);
  });

  test("no finance alert when pending ACH covers full balance (processing = informational only)", () => {
    const balances = makeBalances(); // 1500.00 balance
    const pendingByLease = new Map([[LEASE_A, 150000]]); // $1500 pending ACH
    const attention = buildAttention({ tenants: makeTenants(), balances, pendingByLease, leaseByTenant: balances.leaseByTenant });
    const finAlerts = attention.filter((a) => a.kind === "finance");
    assert.equal(finAlerts.length, 0, "Pending covers balance → zero finance alerts (payment processing is informational, not actionable)");
  });

  test("still shows 'Balance due' when pending only partially covers balance", () => {
    const balances = makeBalances(); // $1500 balance
    const pendingByLease = new Map([[LEASE_A, 50000]]); // only $500 pending
    const attention = buildAttention({ tenants: makeTenants(), balances, pendingByLease, leaseByTenant: balances.leaseByTenant });
    const finAlert = attention.find((a) => a.kind === "finance");
    assert.equal(finAlert?.severity, 1, "Partial pending → still severity 1 (Balance due)");
  });
});

describe("co-tenant dedup: owing count logic", () => {
  test("coTenantIds are excluded from the owing count", () => {
    const balances = makeBalances();
    const tenants = makeTenants();
    // This replicates what LandlordDashboard.jsx now does (uses effectiveStanding):
    const owingCount = tenants.filter((t) => {
      if (balances.coTenantIds?.has(t.id)) return false;
      return effectiveStanding(t, balances, { pendingByLease: new Map(), leaseByTenant: balances.leaseByTenant }).status === "owes";
    }).length;
    assert.equal(owingCount, 1, `Expected 1 unique lease owing, got ${owingCount}`);
  });

  test("owing count is 0 when pending ACH covers full balance", () => {
    const balances = makeBalances();
    const tenants = makeTenants();
    const pendingByLease = new Map([[LEASE_A, 150000]]);
    const owingCount = tenants.filter((t) => {
      if (balances.coTenantIds?.has(t.id)) return false;
      return effectiveStanding(t, balances, { pendingByLease, leaseByTenant: balances.leaseByTenant }).status === "owes";
    }).length;
    assert.equal(owingCount, 0, `Expected 0 owing when pending covers balance, got ${owingCount}`);
  });

  test("without fix, old logic would count 2 (the regression we're guarding against)", () => {
    const balances = makeBalances();
    const tenants = makeTenants();
    // Old broken logic (no coTenantIds check):
    const brokenCount = tenants.filter((t) => rentStanding(t, balances).status === "owes").length;
    assert.equal(brokenCount, 2, "Without the fix, both co-tenants show as owing (documented regression)");
  });
});

describe("co-tenant dedup: coTenantIds Set semantics", () => {
  test("non-co-tenant lease produces an empty coTenantIds", () => {
    const byTenant = new Map([["single-tenant-id", 150000]]);
    const coTenantIds = new Set(); // no duplicates
    const balances = { mode: "ledger", byTenant, coTenantIds };
    assert.equal(coTenantIds.size, 0);
    const attention = buildAttention({
      tenants: [{ id: "single-tenant-id", name: "Solo", unit_id: "unit-solo", archived: false, units: { unit_number: "1" } }],
      balances,
    });
    assert.equal(attention.filter(a => a.kind === "finance").length, 1);
  });
});
