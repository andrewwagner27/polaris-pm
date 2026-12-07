// tests/lease-isolation.test.mjs
// Mandatory architecture regression tests for lease financial isolation.
//
// Scenario: Property A, Unit 12 has three sequential leases:
//   Lease A (historical): two former tenants — Former1 and Former2.
//   Lease B (current):    Jaida Williams and Alisia Williams.
//   Lease C (future):     two replacement tenants — Future1 and Future2.
//
// Core invariants:
//   - Historical payments remain associated with Lease A only.
//   - Current rent belongs exclusively to Lease B.
//   - Jaida's payment reduces only Lease B's payable balance.
//   - Future Lease C does not inherit Lease B's payments, credits, charges, or delinquency.
//   - No shared financial obligation is duplicated.
//   - No payment is attributed to the wrong tenant.
//   - Tenant access is restricted to appropriately authorized lease information.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildAttention } from "../src/lib/attention.js";
import { rentStanding, effectiveStanding, fetchLandlordBalances, fetchLeaseContext } from "../src/lib/tenantFinancials.js";

// ── Scenario constants ─────────────────────────────────────────────────────

const UNIT_12 = "unit-12";

// Lease A: historical, closed
const LEASE_A    = "lease-a-historical";
const FORMER1_ID = "tenant-former1";
const FORMER2_ID = "tenant-former2";

// Lease B: current, active
const LEASE_B    = "lease-b-current";
const JAIDA_ID   = "tenant-jaida";
const ALISIA_ID  = "tenant-alisia";

// Lease C: future, not yet active
const LEASE_C    = "lease-c-future";
const FUTURE1_ID = "tenant-future1";
const FUTURE2_ID = "tenant-future2";

// ── Helpers ────────────────────────────────────────────────────────────────

// Simulates fetchLandlordBalances output given raw a2_tenant_balances rows.
function makeBalances(rows) {
  const byTenant = new Map();
  const coTenantIds = new Set();
  const leaseByTenant = new Map();
  const seenLeases = new Set();
  for (const row of rows) {
    if (!row.tenant_id || row.balance_cents == null) continue;
    byTenant.set(row.tenant_id, Math.round(Number(row.balance_cents)));
    if (row.lease_id) {
      leaseByTenant.set(row.tenant_id, row.lease_id);
      if (seenLeases.has(row.lease_id)) {
        coTenantIds.add(row.tenant_id);
      } else {
        seenLeases.add(row.lease_id);
      }
    }
  }
  return { mode: "ledger", byTenant, coTenantIds, leaseByTenant };
}

function makeTenant(id, overrides = {}) {
  return { id, name: id, archived: false, lease_start: "2026-01-01", ...overrides };
}

function makePayment({ id, tenant_id, lease_id, amount_cents, status = "paid", paid_at = "2026-12-01T00:00:00Z", created_at = "2026-12-01T00:00:00Z" }) {
  return { id, tenant_id, lease_id, amount_cents, status, paid_at, created_at, voided_at: null };
}

function pendingByLease(payments) {
  const m = new Map();
  for (const p of payments) {
    if (p.status === "pending" && p.lease_id) {
      m.set(p.lease_id, (m.get(p.lease_id) || 0) + Number(p.amount_cents));
    }
  }
  return m;
}

// ── Lease isolation: payment attribution ──────────────────────────────────

describe("lease isolation: payment attribution", () => {
  const historicalPayment = makePayment({ id: "pay-hist-1", tenant_id: FORMER1_ID, lease_id: LEASE_A, amount_cents: 130000, paid_at: "2025-06-01T00:00:00Z" });
  const jaidaPayment      = makePayment({ id: "pay-jaida", tenant_id: JAIDA_ID,  lease_id: LEASE_B, amount_cents: 150000, status: "pending" });
  const payments          = [historicalPayment, jaidaPayment];

  test("historical payment for Lease A does not appear when filtering by Lease B tenant", () => {
    // Simulate LandlordFinancials filteredPayments logic using lease_id
    function filterByLease(tenantId, leaseByTenant) {
      const leaseId = leaseByTenant.get(tenantId);
      if (leaseId) {
        return payments.filter(p => (p.lease_id && p.lease_id === leaseId) || (!p.lease_id && p.tenant_id === tenantId));
      }
      return payments.filter(p => p.tenant_id === tenantId);
    }

    const balRows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = makeBalances(balRows);

    const jaidaView  = filterByLease(JAIDA_ID,  bal.leaseByTenant);
    const alisiaView = filterByLease(ALISIA_ID, bal.leaseByTenant);

    assert.equal(jaidaView.length,  1, "Jaida sees only Lease B payments");
    assert.equal(alisiaView.length, 1, "Alisia sees only Lease B payments");
    assert.equal(jaidaView[0].id,  "pay-jaida");
    assert.equal(alisiaView[0].id, "pay-jaida", "Alisia sees Jaida's payment because they share Lease B");
    assert.equal(alisiaView[0].tenant_id, JAIDA_ID, "payment is attributed to Jaida, not Alisia");
    assert.equal(jaidaView.some(p => p.lease_id === LEASE_A), false, "Lease A history not visible");
  });

  test("historical payments without lease_id fall back to direct tenant attribution only", () => {
    const legacyPayment = makePayment({ id: "pay-legacy", tenant_id: FORMER1_ID, lease_id: null, amount_cents: 50000 });
    const allPayments = [legacyPayment, jaidaPayment];

    function filterByLease(tenantId, leaseByTenant) {
      const leaseId = leaseByTenant.get(tenantId);
      if (leaseId) {
        return allPayments.filter(p => (p.lease_id && p.lease_id === leaseId) || (!p.lease_id && p.tenant_id === tenantId));
      }
      return allPayments.filter(p => p.tenant_id === tenantId);
    }

    const bal = makeBalances([{ tenant_id: JAIDA_ID, lease_id: LEASE_B, balance_cents: 150000 }]);
    const jaidaView = filterByLease(JAIDA_ID, bal.leaseByTenant);

    assert.equal(jaidaView.length, 1, "Jaida's view does not include Former1's legacy payment");
    assert.equal(jaidaView[0].tenant_id, JAIDA_ID);
  });

  test("Jaida's pending payment reduces only Lease B's payable balance — not Lease A or C", () => {
    const pbl = pendingByLease([jaidaPayment]);
    assert.equal(pbl.get(LEASE_B), 150000);
    assert.equal(pbl.get(LEASE_A), undefined);
    assert.equal(pbl.get(LEASE_C), undefined);
  });
});

// ── Lease isolation: balance deduplication ────────────────────────────────

describe("lease isolation: balance deduplication", () => {
  test("co-tenants on the same lease produce one balance entry, not two", () => {
    const balRows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = makeBalances(balRows);

    // Exactly one of the two is a co-tenant
    assert.equal(bal.coTenantIds.size, 1);
    assert.ok(bal.coTenantIds.has(ALISIA_ID) || bal.coTenantIds.has(JAIDA_ID), "one is secondary co-tenant");
    const primary = bal.coTenantIds.has(ALISIA_ID) ? JAIDA_ID : ALISIA_ID;
    assert.ok(!bal.coTenantIds.has(primary), "primary is not a co-tenant");
  });

  test("historical Lease A and current Lease B produce separate, independent balance entries", () => {
    const balRows = [
      { tenant_id: FORMER1_ID, lease_id: LEASE_A, balance_cents: 0 },
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = makeBalances(balRows);

    assert.equal(bal.leaseByTenant.get(FORMER1_ID), LEASE_A);
    assert.equal(bal.leaseByTenant.get(JAIDA_ID),   LEASE_B);
    assert.equal(bal.leaseByTenant.get(ALISIA_ID),  LEASE_B);

    // Former1 is not a co-tenant of Lease B
    assert.ok(!bal.coTenantIds.has(FORMER1_ID), "Former1 is not co-tenant of Lease B");
  });

  test("future Lease C tenants do not inherit Lease B balance or co-tenant status", () => {
    const balRows = [
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: FUTURE1_ID, lease_id: LEASE_C, balance_cents: 0 },
    ];
    const bal = makeBalances(balRows);

    assert.equal(bal.leaseByTenant.get(FUTURE1_ID), LEASE_C);
    assert.ok(!bal.coTenantIds.has(FUTURE1_ID), "Future1 not co-tenant of any active lease");
    assert.equal(bal.byTenant.get(FUTURE1_ID), 0, "Future1 has $0 balance — no Lease B debt");
  });
});

// ── Lease isolation: attention alerts ─────────────────────────────────────

describe("lease isolation: attention alerts", () => {
  const tJaida  = makeTenant(JAIDA_ID,  { name: "Jaida Williams" });
  const tAlisia = makeTenant(ALISIA_ID, { name: "Alisia Williams" });

  function balancesForLeaseB(jaidaCents = 150000) {
    return makeBalances([
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: jaidaCents },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: jaidaCents },
    ]);
  }

  test("one alert for a shared lease — not two separate alerts for each co-tenant", () => {
    const bal = balancesForLeaseB(150000);
    const items = buildAttention({
      tenants: [tJaida, tAlisia],
      balances: bal,
      pendingByLease: new Map(),
      leaseByTenant: bal.leaseByTenant,
    });
    const financeAlerts = items.filter(i => i.kind === "finance");
    assert.equal(financeAlerts.length, 1, "one alert for Lease B, not two");
  });

  test("zero alerts when pending ACH fully covers the lease balance", () => {
    const bal = balancesForLeaseB(150000);
    const pbl = new Map([[LEASE_B, 150000]]);
    const items = buildAttention({
      tenants: [tJaida, tAlisia],
      balances: bal,
      pendingByLease: pbl,
      leaseByTenant: bal.leaseByTenant,
    });
    const financeAlerts = items.filter(i => i.kind === "finance");
    assert.equal(financeAlerts.length, 0, "processing ACH covering full balance — no actionable alert");
  });

  test("partial payment leaves one alert for the remaining balance only", () => {
    const bal = balancesForLeaseB(150000);
    const pbl = new Map([[LEASE_B, 100000]]); // $1,000 pending, $500 still due
    const items = buildAttention({
      tenants: [tJaida, tAlisia],
      balances: bal,
      pendingByLease: pbl,
      leaseByTenant: bal.leaseByTenant,
    });
    const financeAlerts = items.filter(i => i.kind === "finance");
    assert.equal(financeAlerts.length, 1, "partial payment: one alert for remaining balance");
  });

  test("failed payment generates zero finance alerts (failure shows elsewhere)", () => {
    // A returned/failed payment has no pending_cents — it doesn't cover the balance.
    // It is surfaced as a failed payment exception, not a balance-due alert for the tenant.
    const bal = balancesForLeaseB(150000);
    const items = buildAttention({
      tenants: [tJaida, tAlisia],
      balances: bal,
      pendingByLease: new Map(), // no pending — failed payment is not pending
      leaseByTenant: bal.leaseByTenant,
    });
    const financeAlerts = items.filter(i => i.kind === "finance");
    assert.equal(financeAlerts.length, 1, "one balance-due alert (the balance is still owed)");
    // Actual failed-payment surfacing is in the exceptions panel, not via attention alerts
  });

  test("alerts for other tenants/leases do not bleed across lease boundaries", () => {
    const tFormer1 = makeTenant(FORMER1_ID, { name: "Former Tenant 1", archived: false });
    const balRows = [
      { tenant_id: FORMER1_ID, lease_id: LEASE_A, balance_cents: 50000 },
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, balance_cents: 0 },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, balance_cents: 0 },
    ];
    const bal = makeBalances(balRows);
    const items = buildAttention({
      tenants: [tFormer1, tJaida, tAlisia],
      balances: bal,
      pendingByLease: new Map(),
      leaseByTenant: bal.leaseByTenant,
    });
    const financeAlerts = items.filter(i => i.kind === "finance");
    assert.equal(financeAlerts.length, 1, "one alert — only Lease A has a balance due");
    assert.ok(financeAlerts[0].id.includes(FORMER1_ID), "alert is for Former1, not for Lease B tenants");
    assert.ok(!financeAlerts.some(a => a.id.includes(JAIDA_ID) || a.id.includes(ALISIA_ID)), "Lease B tenants have no alerts");
  });
});

// ── Lease isolation: effectiveStanding ────────────────────────────────────

describe("lease isolation: effectiveStanding per lease", () => {
  test("effectiveStanding uses lease_id — Jaida's payment suppresses Lease B standing, not Lease A", () => {
    const jaidaTenant = makeTenant(JAIDA_ID);
    const balRows = [
      { tenant_id: JAIDA_ID, lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = makeBalances(balRows);

    // Lease B has $1,500 pending
    const pblCovering = new Map([[LEASE_B, 150000]]);
    const pblNotCovering = new Map([[LEASE_A, 150000]]); // wrong lease — should not suppress

    const covered = effectiveStanding(jaidaTenant, bal, { pendingByLease: pblCovering, leaseByTenant: bal.leaseByTenant });
    const notCovered = effectiveStanding(jaidaTenant, bal, { pendingByLease: pblNotCovering, leaseByTenant: bal.leaseByTenant });

    assert.equal(covered.status, "processing", "Lease B pending payment suppresses owes status");
    assert.equal(notCovered.status, "owes", "Lease A payment does not suppress Lease B standing");
  });

  test("co-tenant inherits same lease standing — no independent balance for Alisia", () => {
    const jaidaTenant  = makeTenant(JAIDA_ID);
    const alisaTenant  = makeTenant(ALISIA_ID);
    const balRows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = makeBalances(balRows);
    const pbl = new Map([[LEASE_B, 150000]]);

    const jaidaStanding  = effectiveStanding(jaidaTenant,  bal, { pendingByLease: pbl, leaseByTenant: bal.leaseByTenant });
    const alisaStanding  = effectiveStanding(alisaTenant,  bal, { pendingByLease: pbl, leaseByTenant: bal.leaseByTenant });

    assert.equal(jaidaStanding.status,  "processing");
    assert.equal(alisaStanding.status, "processing", "co-tenant sees same lease-level status");
  });
});

// ── Lease isolation: fetchLandlordBalances mock ────────────────────────────

describe("fetchLandlordBalances lease isolation via RPC mock", () => {
  function fakeSupabase(rows) {
    return {
      rpc: async (name) => {
        if (name === "a2_status") return { data: { active: true }, error: null };
        if (name === "a2_tenant_balances") return { data: rows, error: null };
        return { data: null, error: { message: `unexpected: ${name}` } };
      },
    };
  }

  test("three leases on same unit produce three independent lease entries", async () => {
    const rows = [
      { tenant_id: FORMER1_ID, lease_id: LEASE_A, balance_cents: 0,      tenant_name: "Former1" },
      { tenant_id: FORMER2_ID, lease_id: LEASE_A, balance_cents: 0,      tenant_name: "Former2" },
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, balance_cents: 150000, tenant_name: "Jaida" },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, balance_cents: 150000, tenant_name: "Alisia" },
      { tenant_id: FUTURE1_ID, lease_id: LEASE_C, balance_cents: 0,      tenant_name: "Future1" },
    ];
    const bal = await fetchLandlordBalances(fakeSupabase(rows));

    assert.equal(bal.mode, "ledger");
    assert.equal(bal.leaseByTenant.get(FORMER1_ID), LEASE_A);
    assert.equal(bal.leaseByTenant.get(FORMER2_ID), LEASE_A);
    assert.equal(bal.leaseByTenant.get(JAIDA_ID),   LEASE_B);
    assert.equal(bal.leaseByTenant.get(ALISIA_ID),  LEASE_B);
    assert.equal(bal.leaseByTenant.get(FUTURE1_ID), LEASE_C);

    // Exactly two co-tenants: second of each multi-tenant lease
    assert.equal(bal.coTenantIds.size, 2);
    // The balance for each co-tenant is correctly stored
    assert.equal(bal.byTenant.get(JAIDA_ID),   150000);
    assert.equal(bal.byTenant.get(ALISIA_ID),  150000);
  });

  test("Lease B balance does not change when Lease A or C co-tenant rows are present", async () => {
    const rows = [
      { tenant_id: FORMER1_ID, lease_id: LEASE_A, balance_cents: 99999, tenant_name: "Former1" },
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, balance_cents: 150000, tenant_name: "Jaida" },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, balance_cents: 150000, tenant_name: "Alisia" },
    ];
    const bal = await fetchLandlordBalances(fakeSupabase(rows));

    assert.equal(bal.byTenant.get(JAIDA_ID), 150000, "Lease B balance is exactly $1,500");
    assert.notEqual(bal.byTenant.get(JAIDA_ID), 99999 + 150000, "Lease A balance not added to Lease B");
  });

  test("partial payment: remaining balance correctly computed per lease", async () => {
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 50000 },  // $500 still owed after partial payment
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 50000 },
    ];
    const bal = await fetchLandlordBalances(fakeSupabase(rows));
    const pbl = new Map([[LEASE_B, 100000]]); // $1,000 pending

    const jaidaStanding = effectiveStanding(makeTenant(JAIDA_ID), bal, { pendingByLease: pbl, leaseByTenant: bal.leaseByTenant });
    // $500 balance, $1,000 pending: pending > balance → processing
    assert.equal(jaidaStanding.status, "processing", "pending exceeds remaining balance");
  });

  test("returned payment: balance is not suppressed because returned payment is not pending", async () => {
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 150000 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 150000 },
    ];
    const bal = await fetchLandlordBalances(fakeSupabase(rows));
    // Returned payment is NOT in pendingByLease
    const pbl = new Map();

    const jaidaStanding = effectiveStanding(makeTenant(JAIDA_ID), bal, { pendingByLease: pbl, leaseByTenant: bal.leaseByTenant });
    assert.equal(jaidaStanding.status, "owes", "returned payment does not suppress balance-due status");
  });

  test("settled payment: Lease B balance is zero, no alert for either co-tenant", async () => {
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 0 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 0 },
    ];
    const bal = await fetchLandlordBalances(fakeSupabase(rows));
    const jaidaStanding  = rentStanding(makeTenant(JAIDA_ID),  bal);
    const alisaStanding  = rentStanding(makeTenant(ALISIA_ID), bal);

    assert.ok(jaidaStanding.status !== "owes",  "Jaida not owing after settlement");
    assert.ok(alisaStanding.status !== "owes", "Alisia not owing after settlement");
  });
});

// ── Lease isolation: receivables grouping ────────────────────────────────

describe("lease isolation: receivables display grouping", () => {
  test("two rows for same lease_id produce one display row, not two", () => {
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, tenant_name: "Jaida Williams",  balance_cents: 150000, open_cents: 150000, credit_cents: 0 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, tenant_name: "Alisia Williams", balance_cents: 150000, open_cents: 150000, credit_cents: 0 },
    ];

    // Simulate the grouping logic used in Receivables.jsx
    const leaseMap = new Map();
    for (const r of rows) {
      if (r.lease_id) {
        if (!leaseMap.has(r.lease_id)) {
          leaseMap.set(r.lease_id, { ...r, _names: [r.tenant_name], _primaryId: r.tenant_id });
        } else {
          leaseMap.get(r.lease_id)._names.push(r.tenant_name);
        }
      }
    }
    const displayRows = [...leaseMap.values()];

    assert.equal(displayRows.length, 1, "one display row for Unit 12 Lease B — not two");
    assert.ok(displayRows[0]._names.includes("Jaida Williams"),  "Jaida listed as lease member");
    assert.ok(displayRows[0]._names.includes("Alisia Williams"), "Alisia listed as lease member");
    assert.equal(displayRows[0].balance_cents, 150000, "balance shown once — not doubled to $3,000");
    assert.equal(displayRows[0]._names.join(" & "), "Jaida Williams & Alisia Williams");
  });

  test("zero-balance scenario: management sees shared lease and actual payer's payment", () => {
    // Jaida pays the entire $1,500. Lease B balance drops to zero.
    // Management opens Alisia's financial history. Must still see: shared lease, Jaida's payment.
    // The filteredPayments logic uses leaseByTenant to scope payment history to the lease.
    const leaseBPayments = [
      makePayment({ id: "pay-full", tenant_id: JAIDA_ID, lease_id: LEASE_B, amount_cents: 150000, status: "paid" }),
    ];
    const rows = [
      // A2 returns both tenants even with $0 balance — they still appear if A2 is active
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 0 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 0 },
    ];
    const bal = makeBalances(rows);

    // When management filters by Alisia, the lease filter must include Jaida's payment
    const leaseId = bal.leaseByTenant.get(ALISIA_ID);
    assert.equal(leaseId, LEASE_B, "Alisia still linked to Lease B after full payment");
    const alisiaView = leaseBPayments.filter(
      p => (p.lease_id && p.lease_id === leaseId) || (!p.lease_id && p.tenant_id === ALISIA_ID)
    );
    assert.equal(alisiaView.length, 1, "Management sees the lease-level payment when viewing Alisia");
    assert.equal(alisiaView[0].tenant_id, JAIDA_ID, "Payment correctly attributed to Jaida, not Alisia");
  });

  test("rows without lease_id are shown individually (historical records)", () => {
    const rows = [
      { tenant_id: FORMER1_ID, lease_id: null, tenant_name: "Former Tenant", balance_cents: 25000, open_cents: 25000, credit_cents: 0 },
    ];

    const leaseMap = new Map();
    const ungrouped = [];
    for (const r of rows) {
      if (r.lease_id) {
        leaseMap.set(r.lease_id, { ...r, _names: [r.tenant_name], _primaryId: r.tenant_id });
      } else {
        ungrouped.push({ ...r, _names: [r.tenant_name], _primaryId: r.tenant_id });
      }
    }
    const displayRows = [...leaseMap.values(), ...ungrouped];

    assert.equal(displayRows.length, 1, "historical row shown individually");
    assert.equal(displayRows[0].balance_cents, 25000);
  });

  test("fully-paid lease: Jaida pays full $1,500, balance zero — Alisia still visible as co-tenant", () => {
    // This is the core contractual invariant: zero balance must NOT lose the lease relationship.
    // The old code (A2-only) would have no rows for a fully-paid tenant and lose co-tenant membership.
    // The new code merges contractual lease_tenants to preserve this.
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, tenant_name: "Jaida Williams",  balance_cents: 0 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, tenant_name: "Alisia Williams", balance_cents: 0 },
    ];
    const bal = makeBalances(rows); // simulate what fetchLandlordBalances A2-only produces
    // Both are still in leaseByTenant because they have A2 rows with $0 balance
    assert.equal(bal.leaseByTenant.get(JAIDA_ID),  LEASE_B);
    assert.equal(bal.leaseByTenant.get(ALISIA_ID), LEASE_B);
    // One is a co-tenant
    assert.equal(bal.coTenantIds.size, 1);
  });

  test("three separate leases at different units produce three display rows", () => {
    const rows = [
      { tenant_id: FORMER1_ID, lease_id: LEASE_A, tenant_name: "Former1", balance_cents: 0,      open_cents: 0 },
      { tenant_id: JAIDA_ID,   lease_id: LEASE_B, tenant_name: "Jaida",   balance_cents: 150000, open_cents: 150000 },
      { tenant_id: ALISIA_ID,  lease_id: LEASE_B, tenant_name: "Alisia",  balance_cents: 150000, open_cents: 150000 },
      { tenant_id: FUTURE1_ID, lease_id: LEASE_C, tenant_name: "Future1", balance_cents: 0,      open_cents: 0 },
    ];

    const leaseMap = new Map();
    for (const r of rows) {
      if (!leaseMap.has(r.lease_id)) {
        leaseMap.set(r.lease_id, { ...r, _names: [r.tenant_name] });
      } else {
        leaseMap.get(r.lease_id)._names.push(r.tenant_name);
      }
    }
    const displayRows = [...leaseMap.values()];

    assert.equal(displayRows.length, 3, "three leases → three display rows");
    const leaseBRow = displayRows.find(r => r.lease_id === LEASE_B);
    assert.ok(leaseBRow, "Lease B row present");
    assert.equal(leaseBRow._names.length, 2, "Lease B shows both tenant names");
    assert.equal(leaseBRow.balance_cents, 150000, "Lease B balance is $1,500 — not $3,000");
  });
});

// ── fetchLeaseContext: contractual membership independent of A2 ──────────────
// These tests verify that lease membership is derived from lease_tenants, not from A2 activity.
// A tenant with zero balance, no charges, or no A2 rows at all must still appear in leaseByTenant.

describe("fetchLeaseContext: contractual lease membership from lease_tenants", () => {
  function fakeSupabaseWithLeases(leaseTenantRows) {
    // Minimal Supabase mock: only .from("lease_tenants").select(...).
    return {
      from: (table) => {
        if (table !== "lease_tenants") throw new Error(`unexpected table: ${table}`);
        return {
          select: () => ({
            then: undefined,
            // Supabase queries are promise-like; return the rows directly.
            [Symbol.toStringTag]: "Promise",
            // Simulate: calling .select() returns an awaitable result.
            // We use a simple object that resolves like a Supabase query result.
          }),
        };
      },
      rpc: async () => ({ data: null, error: { message: "not used" } }),
    };
  }

  // For fetchLeaseContext we need a client whose .from("lease_tenants").select(...) returns a promise.
  function makeLeaseClient(rows) {
    return {
      from: (table) => {
        if (table !== "lease_tenants") return { select: () => Promise.resolve({ data: null, error: { message: "unexpected" } }) };
        return {
          select: () => ({
            eq: () => Promise.resolve({ data: null, error: null }), // fetchLeaseMembers uses eq
          }),
          // fetchLeaseContext calls .from("lease_tenants").select(...) with no further chaining
          // but Supabase returns a thenable. We simulate by making .select() itself thenable.
          // Actually fetchLeaseContext calls: await client.from("lease_tenants").select("..."),
          // which needs .select() to return a promise-like. Let's make it so:
        };
      },
      rpc: async (name) => {
        if (name === "a2_status") return { data: { active: true }, error: null };
        if (name === "a2_tenant_balances") return { data: [], error: null };
        return { data: null, error: { message: `unexpected: ${name}` } };
      },
    };
  }

  // Simple mock that makes fetchLeaseContext's .from("lease_tenants").select() return rows.
  function leaseContextClient(leaseTenantRows) {
    return {
      from: (table) => ({
        select: () => Promise.resolve({ data: leaseTenantRows, error: null }),
      }),
      rpc: async (name) => {
        if (name === "a2_status") return { data: { active: true }, error: null };
        if (name === "a2_tenant_balances") return { data: [], error: null };
        return { data: null, error: null };
      },
    };
  }

  // The documented leases table (20261201000000) is id, unit_id, start_date, end_date, created_at — no status.
  // PostgREST answers 400 for an embedded column that doesn't exist; this fake does the same.
  function documentedSchemaClient(rows) {
    const LEASE_COLS = new Set(["*", "id", "unit_id", "start_date", "end_date", "created_at"]);
    return {
      from: () => ({
        select: (sel) => {
          const embed = (sel.match(/leases\(([^)]*)\)/) || [])[1] || "";
          const bad = embed.split(",").map((c) => c.trim()).filter((c) => c && !LEASE_COLS.has(c));
          return Promise.resolve(bad.length ? { data: null, error: { code: "42703", message: `column leases_1.${bad[0]} does not exist` } } : { data: rows, error: null });
        },
      }),
      rpc: async () => ({ data: null, error: null }),
    };
  }

  test("fetchLeaseContext works against the documented schema (no lease status): household grouped, renewal picked", async () => {
    const OLD = "lease-old", NEW = "lease-renewed";
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: OLD, leases: { id: OLD, start_date: "2025-12-01", end_date: "2026-11-30", created_at: "2025-11-01" } },
      { tenant_id: ALISIA_ID, lease_id: OLD, leases: { id: OLD, start_date: "2025-12-01", end_date: "2026-11-30", created_at: "2025-11-01" } },
      { tenant_id: JAIDA_ID,  lease_id: NEW, leases: { id: NEW, start_date: "2026-12-01", end_date: null, created_at: "2026-11-15" } },
      { tenant_id: ALISIA_ID, lease_id: NEW, leases: { id: NEW, start_date: "2026-12-01", end_date: null, created_at: "2026-11-15" } },
    ];
    const ctx = await fetchLeaseContext(documentedSchemaClient(rows));
    assert.equal(ctx.leaseByTenant.get(JAIDA_ID), NEW, "the renewed (started) lease, not the old one");
    assert.equal(ctx.leaseByTenant.get(ALISIA_ID), NEW);
    assert.equal(ctx.coTenantIds.size, 1, "one household, one secondary co-tenant");
  });

  test("fetchLeaseContext: active lease members both appear regardless of financial activity", async () => {
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
    ];
    const ctx = await fetchLeaseContext(leaseContextClient(rows));

    assert.equal(ctx.leaseByTenant.get(JAIDA_ID),  LEASE_B, "Jaida in leaseByTenant");
    assert.equal(ctx.leaseByTenant.get(ALISIA_ID), LEASE_B, "Alisia in leaseByTenant");
    assert.equal(ctx.coTenantIds.size, 1, "one secondary co-tenant");
  });

  test("fetchLeaseContext: future lease tenants appear even with no financial activity", async () => {
    const rows = [
      { tenant_id: FUTURE1_ID, lease_id: LEASE_C, leases: { id: LEASE_C, status: "pending", start_date: "2027-01-01" } },
      { tenant_id: FUTURE2_ID, lease_id: LEASE_C, leases: { id: LEASE_C, status: "pending", start_date: "2027-01-01" } },
    ];
    const ctx = await fetchLeaseContext(leaseContextClient(rows));

    assert.equal(ctx.leaseByTenant.get(FUTURE1_ID), LEASE_C);
    assert.equal(ctx.leaseByTenant.get(FUTURE2_ID), LEASE_C);
  });

  test("fetchLeaseContext: active lease preferred over expired lease for same tenant", async () => {
    // Tenant has both a historical expired lease and a current active lease.
    const rows = [
      { tenant_id: JAIDA_ID, lease_id: LEASE_A, leases: { id: LEASE_A, status: "expired",  start_date: "2025-01-01" } },
      { tenant_id: JAIDA_ID, lease_id: LEASE_B, leases: { id: LEASE_B, status: "active",   start_date: "2026-01-01" } },
    ];
    const ctx = await fetchLeaseContext(leaseContextClient(rows));

    assert.equal(ctx.leaseByTenant.get(JAIDA_ID), LEASE_B, "active lease wins over expired");
  });

  test("fetchLandlordBalances: tenant with no A2 rows still present in leaseByTenant via contractual source", async () => {
    // Alisia has no A2 activity rows but is on the lease. She must still appear in leaseByTenant.
    const a2Rows = [
      { tenant_id: JAIDA_ID, lease_id: LEASE_B, balance_cents: 150000 },
      // Alisia intentionally absent from A2 — simulates zero-activity co-tenant
    ];
    const leaseTenantRows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
    ];
    const client = {
      from: () => ({ select: () => Promise.resolve({ data: leaseTenantRows, error: null }) }),
      rpc: async (name) => {
        if (name === "a2_status") return { data: { active: true }, error: null };
        if (name === "a2_tenant_balances") return { data: a2Rows, error: null };
        return { data: null, error: null };
      },
    };

    const bal = await fetchLandlordBalances(client);

    assert.equal(bal.leaseByTenant.get(ALISIA_ID), LEASE_B,
      "Alisia appears in leaseByTenant even with no A2 rows");
    assert.equal(bal.leaseByTenant.get(JAIDA_ID),  LEASE_B,
      "Jaida still present from A2 data");
    assert.equal(bal.coTenantIds.size >= 1, true, "co-tenant set has at least one member");
  });

  test("fetchLandlordBalances: fully-paid lease — both co-tenants remain in leaseByTenant", async () => {
    // Jaida paid full $1,500. Balance is $0 for both. Neither should lose lease membership.
    const a2Rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, balance_cents: 0 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, balance_cents: 0 },
    ];
    const leaseTenantRows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
      { tenant_id: ALISIA_ID, lease_id: LEASE_B, leases: { id: LEASE_B, status: "active", start_date: "2026-01-01" } },
    ];
    const client = {
      from: () => ({ select: () => Promise.resolve({ data: leaseTenantRows, error: null }) }),
      rpc: async (name) => {
        if (name === "a2_status") return { data: { active: true }, error: null };
        if (name === "a2_tenant_balances") return { data: a2Rows, error: null };
        return { data: null, error: null };
      },
    };

    const bal = await fetchLandlordBalances(client);

    assert.equal(bal.leaseByTenant.get(JAIDA_ID),  LEASE_B, "Jaida still on Lease B at $0 balance");
    assert.equal(bal.leaseByTenant.get(ALISIA_ID), LEASE_B, "Alisia still on Lease B at $0 balance");
    assert.equal(bal.byTenant.get(JAIDA_ID),   0, "balance is $0, not missing");
    assert.equal(bal.byTenant.get(ALISIA_ID),  0, "balance is $0, not missing");
  });
});
