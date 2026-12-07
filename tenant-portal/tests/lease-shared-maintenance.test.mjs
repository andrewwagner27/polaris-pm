// tests/lease-shared-maintenance.test.mjs — client half of shared maintenance on a lease.
// Real-database coverage: tests/db/shared-maintenance.e2e.mjs (with STAGED_20261208000000_lease_shared_maintenance).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { maintenanceTenantIds } from "../src/lib/leaseScope.js";

const client = (res) => ({ rpc: async (name) => { assert.equal(name, "wp1_my_lease_tenant_ids"); if (res instanceof Error) throw res; return res; } });

test("own id plus lease-mates from the database", async () => {
  assert.deepEqual(await maintenanceTenantIds(client({ data: ["me", "mate1", "mate2"], error: null }), "me"), ["me", "mate1", "mate2"]);
});
test("own id is always included", async () => {
  assert.deepEqual(await maintenanceTenantIds(client({ data: ["mate1"], error: null }), "me"), ["me", "mate1"]);
});
test("function not deployed / error / throw → own id only (never widened by the client)", async () => {
  assert.deepEqual(await maintenanceTenantIds(client({ data: null, error: { code: "PGRST202" } }), "me"), ["me"]);
  assert.deepEqual(await maintenanceTenantIds(client(new Error("offline")), "me"), ["me"]);
});
test("no tenant record → no ids", async () => {
  assert.deepEqual(await maintenanceTenantIds(client({ data: ["x"], error: null }), null), []);
});
test("tenant maintenance list and Home use the lease scope, not only the caller's tenant_id", () => {
  for (const f of ["../src/TenantMaintenanceList.jsx", "../src/useTenant.js"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(src, /maintenanceTenantIds\(supabase/);
    assert.doesNotMatch(src, /from\("maintenance_requests"\)\s*\.select\(TICKET_COLUMNS\)\s*\.eq\("tenant_id"/);
    assert.match(src, /\.in\("tenant_id", ids/);
  }
});
