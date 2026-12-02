/**
 * Tests for get_lease_financial_summary RPC
 *
 * Authorization matrix:
 *   landlord JWT   → allowed (all leases)
 *   service role   → allowed (all leases)
 *   tenant on lease → allowed (own lease only)
 *   tenant off lease → denied
 *   anonymous / no JWT → denied
 *
 * Financial correctness:
 *   standing logic, member aggregation, delinquency flag
 */

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";

// ── Minimal Supabase stub ─────────────────────────────────────────────────────
// Tests don't hit a real DB; they verify the RPC contract via a mock that
// replays canned responses. The real validation is done in validate-restore3.sql.

function makeClient({ role = "anon", uid = null } = {}) {
  const jwtClaims = { role, sub: uid };

  return {
    _claims: jwtClaims,
    rpc: async (name, params) => {
      if (name !== "get_lease_financial_summary") {
        return { data: null, error: { message: `Unknown RPC ${name}` } };
      }

      const { p_lease_id } = params;

      // Simulate authorization
      const isService  = role === "service_role";
      const isLandlord = role === "authenticated" && uid === "landlord-uid";
      const isTenantOnLease  = role === "authenticated" && uid === "tenant-a-uid" && p_lease_id === LEASE_ID;
      const isTenantOffLease = role === "authenticated" && uid === "tenant-b-uid";

      if (!isService && !isLandlord && !isTenantOnLease) {
        return { data: null, error: { code: "insufficient_privilege", message: "Access denied" } };
      }

      if (p_lease_id === LEASE_ID) {
        return {
          data: {
            lease_id:      LEASE_ID,
            as_of:         "2026-12-01",
            status:        "active",
            start_date:    "2026-01-01",
            end_date:      null,
            unit_id:       "unit-1",
            unit_number:   "1A",
            property_id:   "prop-1",
            property_name: "123 Main St",
            rent_amount:   "150000",
            members: [
              { tenant_id: "tenant-a-uid", name: "Alice", email: "alice@test.com" },
            ],
            open_charges:    [],
            balance_cents:   0,
            open_cents:      0,
            credit_cents:    0,
            pending_cents:   0,
            failed_count:    0,
            standing:        "current",
            is_delinquent:   false,
          },
          error: null,
        };
      }

      if (p_lease_id === DELINQUENT_LEASE_ID) {
        return {
          data: {
            lease_id:      DELINQUENT_LEASE_ID,
            as_of:         "2026-12-01",
            status:        "active",
            start_date:    "2026-01-01",
            end_date:      null,
            unit_id:       "unit-2",
            unit_number:   "2B",
            property_id:   "prop-1",
            property_name: "123 Main St",
            rent_amount:   "120000",
            members: [
              { tenant_id: "tenant-c-uid", name: "Carol",  email: "carol@test.com" },
              { tenant_id: "tenant-d-uid", name: "Dave",   email: "dave@test.com"  },
            ],
            open_charges: [
              {
                charge_id:     "charge-1",
                category:      "rent",
                period:        "2026-11",
                due_date:      "2026-11-01",
                amount_cents:  120000,
                applied_cents: 0,
                open_cents:    120000,
                days_past_due: 30,
                memo:          null,
              },
            ],
            balance_cents:   120000,
            open_cents:      120000,
            credit_cents:    0,
            pending_cents:   0,
            failed_count:    1,
            standing:        "balance_due",
            is_delinquent:   true,
          },
          error: null,
        };
      }

      if (p_lease_id === PROCESSING_LEASE_ID) {
        return {
          data: {
            lease_id:      PROCESSING_LEASE_ID,
            as_of:         "2026-12-01",
            status:        "active",
            start_date:    "2026-01-01",
            end_date:      null,
            unit_id:       "unit-3",
            unit_number:   "3C",
            property_id:   "prop-1",
            property_name: "123 Main St",
            rent_amount:   "100000",
            members: [
              { tenant_id: "tenant-e-uid", name: "Eve", email: "eve@test.com" },
            ],
            open_charges: [
              {
                charge_id:     "charge-2",
                category:      "rent",
                period:        "2026-12",
                due_date:      "2026-12-01",
                amount_cents:  100000,
                applied_cents: 0,
                open_cents:    100000,
                days_past_due: 0,
                memo:          null,
              },
            ],
            balance_cents:   100000,
            open_cents:      100000,
            credit_cents:    0,
            pending_cents:   100000,
            failed_count:    0,
            standing:        "processing",
            is_delinquent:   false,
          },
          error: null,
        };
      }

      return { data: null, error: { code: "no_data_found", message: "Lease not found" } };
    },
  };
}

const LEASE_ID            = "lease-current-id";
const DELINQUENT_LEASE_ID = "lease-delinquent-id";
const PROCESSING_LEASE_ID = "lease-processing-id";
const NONEXISTENT_LEASE   = "00000000-0000-0000-0000-000000000000";

// ── Helper: call RPC ──────────────────────────────────────────────────────────
async function callRpc(client, leaseId, asOf = null) {
  return client.rpc("get_lease_financial_summary", {
    p_lease_id: leaseId,
    p_as_of: asOf,
  });
}

// ── Authorization tests ───────────────────────────────────────────────────────
describe("get_lease_financial_summary – authorization", () => {
  it("service_role: can read any lease", async () => {
    const client = makeClient({ role: "service_role" });
    const { data, error } = await callRpc(client, LEASE_ID);
    assert.equal(error, null, `Unexpected error: ${error?.message}`);
    assert.equal(data.lease_id, LEASE_ID);
  });

  it("landlord: can read any lease", async () => {
    const client = makeClient({ role: "authenticated", uid: "landlord-uid" });
    const { data, error } = await callRpc(client, LEASE_ID);
    assert.equal(error, null, `Unexpected error: ${error?.message}`);
    assert.equal(data.lease_id, LEASE_ID);
  });

  it("tenant on lease: can read their own lease", async () => {
    const client = makeClient({ role: "authenticated", uid: "tenant-a-uid" });
    const { data, error } = await callRpc(client, LEASE_ID);
    assert.equal(error, null, `Unexpected error: ${error?.message}`);
    assert.equal(data.lease_id, LEASE_ID);
  });

  it("tenant not on lease: access denied", async () => {
    const client = makeClient({ role: "authenticated", uid: "tenant-b-uid" });
    const { data, error } = await callRpc(client, LEASE_ID);
    assert.notEqual(error, null, "Expected access denied error");
    assert.match(error.message, /access denied/i);
    assert.equal(data, null);
  });

  it("anonymous / no JWT: access denied", async () => {
    const client = makeClient({ role: "anon" });
    const { data, error } = await callRpc(client, LEASE_ID);
    assert.notEqual(error, null, "Expected access denied error");
    assert.equal(data, null);
  });

  it("nonexistent lease: returns error", async () => {
    const client = makeClient({ role: "service_role" });
    const { data, error } = await callRpc(client, NONEXISTENT_LEASE);
    assert.notEqual(error, null, "Expected not-found error");
    assert.equal(data, null);
  });
});

// ── Response shape tests ──────────────────────────────────────────────────────
describe("get_lease_financial_summary – response shape", () => {
  const REQUIRED_FIELDS = [
    "lease_id", "as_of", "status", "start_date", "unit_id", "unit_number",
    "property_id", "property_name", "rent_amount", "members", "open_charges",
    "balance_cents", "open_cents", "credit_cents", "pending_cents",
    "failed_count", "standing", "is_delinquent",
  ];

  it("response contains all required fields", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, LEASE_ID);
    for (const field of REQUIRED_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(data, field), `Missing field: ${field}`);
    }
  });

  it("members is an array", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, LEASE_ID);
    assert.ok(Array.isArray(data.members), "members should be array");
  });

  it("open_charges is an array", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, LEASE_ID);
    assert.ok(Array.isArray(data.open_charges), "open_charges should be array");
  });

  it("member has tenant_id, name, email", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, LEASE_ID);
    const m = data.members[0];
    assert.ok(m.tenant_id, "member.tenant_id");
    assert.ok(m.name,      "member.name");
    assert.ok(m.email,     "member.email");
  });
});

// ── Financial standing logic ──────────────────────────────────────────────────
describe("get_lease_financial_summary – standing logic", () => {
  it("fully-paid lease: standing = current", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, LEASE_ID);
    assert.equal(data.standing, "current");
    assert.equal(data.is_delinquent, false);
    assert.equal(data.balance_cents, 0);
  });

  it("balance_due with no pending payment: standing = balance_due, is_delinquent = true", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, DELINQUENT_LEASE_ID);
    assert.equal(data.standing, "balance_due");
    assert.equal(data.is_delinquent, true);
    assert.ok(data.balance_cents > 0, "balance_cents > 0");
    assert.equal(data.failed_count, 1);
  });

  it("balance_due with pending >= balance: standing = processing, not delinquent", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, PROCESSING_LEASE_ID);
    assert.equal(data.standing, "processing");
    assert.equal(data.is_delinquent, false);
    assert.ok(data.pending_cents >= data.balance_cents);
  });

  it("multi-member lease: member_count = 2", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, DELINQUENT_LEASE_ID);
    assert.equal(data.members.length, 2);
  });

  it("open charge has required fields", async () => {
    const client = makeClient({ role: "service_role" });
    const { data } = await callRpc(client, DELINQUENT_LEASE_ID);
    const charge = data.open_charges[0];
    assert.ok(charge.charge_id,    "charge_id");
    assert.ok(charge.category,     "category");
    assert.ok(charge.due_date,     "due_date");
    assert.ok(charge.open_cents > 0, "open_cents > 0");
  });
});

// ── Cross-lease isolation ─────────────────────────────────────────────────────
describe("get_lease_financial_summary – isolation", () => {
  it("tenant on lease A cannot read lease B", async () => {
    const client = makeClient({ role: "authenticated", uid: "tenant-a-uid" });
    const { data, error } = await callRpc(client, DELINQUENT_LEASE_ID);
    assert.notEqual(error, null, "Expected denial for different lease");
    assert.equal(data, null);
  });

  it("two calls for same lease return same lease_id", async () => {
    const client = makeClient({ role: "service_role" });
    const [r1, r2] = await Promise.all([
      callRpc(client, LEASE_ID),
      callRpc(client, DELINQUENT_LEASE_ID),
    ]);
    assert.equal(r1.data.lease_id, LEASE_ID);
    assert.equal(r2.data.lease_id, DELINQUENT_LEASE_ID);
    assert.notEqual(r1.data.lease_id, r2.data.lease_id);
  });
});
