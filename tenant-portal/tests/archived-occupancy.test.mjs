// Archived (past) tenants must not count as occupying a unit on the dashboard, properties or reports pages.
// Before this, a tenant archived after move-out (or a test record archived after onboarding tests) kept the
// unit "occupied" and could displace the current tenant in the rent roll (units.map + tenants.find).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The dashboard loads through useScopedLoad (property scope): the same filter is applied to the loaded list before
// occupancy and the rent roll are computed, and no other tenant list reaches the page.
test("src/LandlordDashboard.jsx drops archived tenants before computing occupancy and the rent roll", () => {
  const src = readFileSync(new URL("../src/LandlordDashboard.jsx", import.meta.url), "utf8");
  assert.ok(src.includes("out.tenants = out.tenants.filter((t) => !t.archived);"), "archived filter missing");
  assert.ok(src.indexOf("out.tenants = out.tenants.filter((t) => !t.archived);") < src.indexOf("return out;"), "filter must run before the data is returned");
  assert.ok(!/setTenants\(/.test(src), "a second, unfiltered tenant list is set");
  // Portfolio Overview (2026-12) derives occupancy and the rent roll from the same filtered d.tenants.
  assert.ok(/occupied\w*\s*=\s*new Set\(d\.tenants/.test(src), "occupancy must use the filtered list");
  assert.ok(/computeRentCollection\(d\.payments, d\.units, d\.tenants/.test(src), "rent roll must use the filtered list");
});

for (const [file, varName] of [["src/LandlordProperties.jsx", "tenantsData"], ["src/LandlordReports.jsx", "tenantsData"]]) {
  test(`${file} drops archived tenants before computing occupancy and the rent roll`, () => {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    // Reports filters where it stores the list; Properties filters in its one loader (shared with the background preload).
    const stored = src.includes(`setTenants((${varName} || []).filter(t => !t.archived));`);
    const loaded = src.includes(`tenants: (${varName} || []).filter(t => !t.archived),`) && src.includes("setTenants(d.tenants);");
    // Reports keeps everything its loader returns in one value, so there is no separate tenant list to set.
    const whole = src.includes(`tenants: (${varName} || []).filter(t => !t.archived),`) && src.includes("setData(d);");
    assert.ok(stored || loaded || whole, "archived filter missing");
    assert.equal((src.match(/setTenants\(/g) || []).length, whole && !loaded ? 0 : 1, "a second, unfiltered tenant list is set");
    assert.ok(!src.includes(`setTenants(${varName} || []);`), "unfiltered tenant list still set");
  });
}
