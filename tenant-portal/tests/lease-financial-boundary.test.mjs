// tests/lease-financial-boundary.test.mjs
// Regression tests for the lease-as-financial-boundary architecture (migration 20261201000000).
//
// Invariants under test:
//   1. balanceTotals deduplicates shared lease obligations — a lease fanned out to N co-tenants
//      must count as ONE obligation in portfolio totals, not N.
//   2. fetchLandlordBalances accumulates per tenant_id — a tenant appearing in multiple rows
//      (e.g. a lease-level fan-out row plus an unapplied credit row) is summed, not overwritten.
//   3. rentStanding correctly reflects shared balances when both co-tenants are looked up independently.
//
// These tests use pure JS (no DB). SQL-level invariants are in supabase/migrations/20261201000000_lease_financial_boundary.sql.
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const F = await import("../src/lib/tenantFinancials.js");
const { balanceTotals } = await import("../src/lib/accounting.js");

const LEASE_ID  = "ce22e2de-e77d-48de-a720-70c0f68bc03f";
const JAIDA_ID  = "e1084c79-4f07-4311-b2e0-aaf2a8d77560";
const ALISIA_ID = "7f0bb03d-8f7b-474c-afbb-a53b74662c83";

// ── balanceTotals: lease deduplication ────────────────────────────────────────

describe("balanceTotals: shared lease obligations counted once", () => {
  test("a single lease row with two co-tenant fan-out rows counts the obligation once", () => {
    // a2_tenant_balances fans out the $1,500 obligation to both Jaida and Alisia.
    // Portfolio aggregate must report $1,500, not $3,000.
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_ID, open_cents: 150000, credit_cents: 0, balance_cents: 150000 },
      { tenant_id: ALISIA_ID, lease_id: LEASE_ID, open_cents: 150000, credit_cents: 0, balance_cents: 150000 },
    ];
    const totals = balanceTotals(rows);
    assert.equal(totals.open_cents,    150000, "open_cents counted once per lease");
    assert.equal(totals.balance_cents, 150000, "balance_cents counted once per lease");
  });

  test("two tenants on different leases both count", () => {
    const OTHER_LEASE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const rows = [
      { tenant_id: JAIDA_ID,  lease_id: LEASE_ID,   open_cents: 150000, credit_cents: 0, balance_cents: 150000 },
      { tenant_id: "other-t", lease_id: OTHER_LEASE, open_cents:  80000, credit_cents: 0, balance_cents:  80000 },
    ];
    const totals = balanceTotals(rows);
    assert.equal(totals.open_cents, 230000, "two separate leases = two obligations");
  });

  test("tenant-level rows (no lease_id) always count — legacy credits and adjustments", () => {
    const rows = [
      { tenant_id: JAIDA_ID, lease_id: null,     open_cents:   5000, credit_cents: 5000, balance_cents: 0 },
      { tenant_id: JAIDA_ID, lease_id: null,     open_cents:      0, credit_cents: 2500, balance_cents: -2500 },
    ];
    const totals = balanceTotals(rows);
    assert.equal(totals.credit_cents, 7500, "tenant-level credits both counted");
    assert.equal(totals.balance_cents, -2500);
  });
});

// ── fetchLandlordBalances: accumulation instead of overwrite ──────────────────

describe("fetchLandlordBalances: multi-row tenant accumulation", () => {
  const makeClient = (rows) => ({
    rpc: async (fn) => {
      if (fn === "a2_status") return { data: { active: true } };
      return { data: rows };
    },
  });

  test("two rows for the same tenant_id are summed, not overwritten", async () => {
    // A tenant with both a lease-level fan-out row and an unapplied credit row.
    const rows = [
      { tenant_id: JAIDA_ID, balance_cents: "150000" }, // lease-level fan-out
      { tenant_id: JAIDA_ID, balance_cents:  "-5000" }, // unapplied credit
    ];
    const result = await F.fetchLandlordBalances(makeClient(rows));
    assert.equal(result.mode, "ledger");
    assert.equal(result.byTenant.get(JAIDA_ID), 145000, "lease balance + credit summed correctly");
  });

  test("co-tenants each have their own independent map entry", async () => {
    const rows = [
      { tenant_id: JAIDA_ID,  balance_cents: "150000" },
      { tenant_id: ALISIA_ID, balance_cents: "150000" },
    ];
    const result = await F.fetchLandlordBalances(makeClient(rows));
    assert.equal(result.byTenant.get(JAIDA_ID),  150000);
    assert.equal(result.byTenant.get(ALISIA_ID), 150000);
  });

  test("rows without tenant_id are ignored", async () => {
    const rows = [
      { lease_id: LEASE_ID, balance_cents: "150000" }, // no tenant_id
    ];
    const result = await F.fetchLandlordBalances(makeClient(rows));
    assert.equal(result.byTenant.size, 0, "lease-only rows without tenant_id do not appear in byTenant");
  });
});

// ── rentStanding: co-tenant shared obligation ─────────────────────────────────

describe("rentStanding: co-tenants share one obligation", () => {
  const balances = (map) => ({ mode: "ledger", byTenant: new Map(map) });

  test("both co-tenants see $1,500 from the same shared lease obligation", () => {
    const b = balances([[JAIDA_ID, 150000], [ALISIA_ID, 150000]]);
    const jaida  = F.rentStanding({ id: JAIDA_ID,  archived: false, lease_start: "2026-12-01" }, b);
    const alisia = F.rentStanding({ id: ALISIA_ID, archived: false, lease_start: "2026-12-01" }, b);
    assert.equal(jaida.cents,  150000);
    assert.equal(alisia.cents, 150000);
    assert.equal(jaida.status,  "owes");
    assert.equal(alisia.status, "owes");
  });

  test("after a shared payment reduces the obligation, both see the reduced balance", () => {
    // $500 pending payment against the shared lease: both tenants see $1,000 remaining.
    const b = balances([[JAIDA_ID, 100000], [ALISIA_ID, 100000]]);
    assert.equal(F.rentStanding({ id: JAIDA_ID,  archived: false }, b).cents, 100000);
    assert.equal(F.rentStanding({ id: ALISIA_ID, archived: false }, b).cents, 100000);
  });

  test("one co-tenant's balance does not affect the other tenant's shown amount", () => {
    const OTHER = "ffffffff-ffff-ffff-ffff-ffffffffffff";
    const b = balances([[JAIDA_ID, 150000]]);
    assert.equal(F.rentStanding({ id: OTHER, archived: false }, b).status, "untracked");
  });
});
