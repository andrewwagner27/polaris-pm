// Repair costs, contractor paperwork and the owner's e-mail stay with management. Source and shape checks; the access rules
// themselves are proven with fictional accounts on the local stack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { TICKET_COLUMNS, STAFF_TICKET_COLUMNS, withPrivate, withPrivateRows } from "../src/lib/maintenanceColumns.js";
import { buildTenantProfile } from "../src/tenantProfile.js";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MONEY = ["cost", "nte_amount", "quote_amount", "quote_notes", "invoice_url", "invoice_notes", "invoice_amount", "receipts"];

test("staff pages get the repair money back on the ticket, tenant pages never ask for it", () => {
  for (const c of MONEY) { assert.ok(!TICKET_COLUMNS.split(", ").includes(c), c); assert.match(STAFF_TICKET_COLUMNS, new RegExp(`maintenance_private\\([^)]*\\b${c}\\b`)); }
  const t = withPrivate({ id: 1, title: "Sink", maintenance_private: { cost: 90, quote_amount: 120 } });
  assert.deepEqual([t.title, t.cost, t.quote_amount, t.invoice_url, "maintenance_private" in t], ["Sink", 90, 120, null, false]);
  assert.equal(withPrivate({ id: 2, maintenance_private: [{ cost: 0 }] }).cost, 0);
  assert.equal(withPrivate({ id: 3, maintenance_private: null }).cost, null); assert.equal(withPrivate(null), null);
  const bad = { data: null, error: { message: "x" } }; assert.equal(withPrivateRows(bad), bad);
});
test("only staff pages ask for the private part", () => {
  const staff = /^(Landlord|Manager)|^lib\/(managerData|maintenanceColumns)/;
  for (const f of readdirSync(new URL("../src", import.meta.url), { recursive: true }).map((x) => x.replace(/\\/g, "/")).filter((x) => /\.jsx?$/.test(x) && !staff.test(x)))
    assert.doesNotMatch(read(`src/${f}`), /STAFF_TICKET_COLUMNS|maintenance_private/, f);
});
test("tenant pages take the building from my_building(), not from its row", () => {
  for (const f of ["src/useTenant.js", "src/TenantOnboarding.jsx"]) { const s = read(f); assert.match(s, /rpc\("my_building"\)/, f); assert.doesNotMatch(s, /properties\(/, f); }
  const p = buildTenantProfile({ authUser: { id: "u", email: "a@test.invalid" }, tenantData: { id: "t", unit_id: "n" }, unitData: { unit_number: "1", property_id: "b", properties: null }, role: "tenant" });
  assert.deepEqual([p.unit, p.property, p.address, p.property_id], ["1", "—", "—", "b"], "a failed building read leaves the page working");
});
test("the migration proves each amount before it clears the ticket, and undoing it needs the owner's word", () => {
  const s = read("supabase/migrations/STAGED_20261225000000_management_only_data.sql"), r = read("supabase/migrations/ROLLBACK_STAGED_20261225000000_management_only_data.sql");
  assert.match(s, /A repair cost did not copy\. Nothing was changed\./); assert.match(s, /before insert or update on public\.maintenance_requests/);
  assert.match(s, /name !~\* '\/\(invoice\|quote\|vendor\)-/); assert.match(s, /drop policy if exists tenant_select_own_property/);
  assert.ok(r.indexOf("expose_private_notes") > 0 && r.indexOf("expose_private_notes") < r.indexOf("maintenance_private"));
});
