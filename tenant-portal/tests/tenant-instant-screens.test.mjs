// Home, Pay Rent and Bulletin open on what is already known, and never on another person's or a pre-payment figure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getCachedBalance, setCachedBalance, invalidateTenantFinancials } from "../src/lib/tenantFinancialCache.js";
import { fetchTenantLedger, fetchRentDue } from "../src/lib/tenantFinancials.js";
import { registerPreload, runPreloads } from "../src/lib/preload.js";

const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a real 'no activity' or 'not set up' answer is remembered; a failure is not", () => {
  for (const reason of ["no_activity", "receivables_inactive"]) {
    invalidateTenantFinancials(null);
    setCachedBalance("t", { state: "unavailable", reason });
    assert.equal(getCachedBalance("t")?.reason, reason);
    assert.equal(getCachedBalance("other"), null);
  }
  invalidateTenantFinancials(null);
  setCachedBalance("t", { state: "unavailable", reason: "error" });
  assert.equal(getCachedBalance("t"), null);
});

test("screens asking at the same time share one read, but never one from before a payment or sign-out", async () => {
  const calls = [];
  const client = { rpc: async (name) => { calls.push(name); await new Promise((r) => setTimeout(r, 5)); return name === "a2_status" ? { data: { active: true } } : { data: [] }; } };
  const a = fetchTenantLedger(client), b = fetchTenantLedger(client);
  invalidateTenantFinancials(null);
  const c = fetchTenantLedger(client);
  await Promise.all([a, b, c]);
  assert.equal(calls.filter((n) => n === "a2_status").length, 2);
  calls.length = 0;
  await Promise.all([fetchRentDue(client, "t1"), fetchRentDue(client, "t1"), fetchRentDue(client, "t2")]);
  assert.equal(calls.length, 2, "one read per tenant");
  await fetchRentDue(client, "t1");
  assert.equal(calls.length, 3, "a finished read is not reused");
});

test("tenant screens load together, with the tenant's id, and one failure doesn't stop the rest", async () => {
  const got = [];
  registerPreload("tenant", async () => { throw new Error("offline"); });
  registerPreload("tenant", async ({ tenantId }) => { got.push(tenantId); });
  await runPreloads("tenant", { tenantId: "t1" }, { delay: 0, together: true }).done;
  assert.deepEqual(got, ["t1"]);
  for (const f of ["HomeDashboard", "RentPaymentScreen", "BulletinBoard", "ActivityLedger", "TenantMaintenanceList", "MessagingScreen", "DocumentsScreen"]) {
    assert.match(read(`${f}.jsx`), /registerPreload\("tenant"/, f);
  }
});

test("background loading waits for this signed-in person's tenant record", () => {
  const src = read("useTenant.js");
  assert.match(src, /cached\?\.userId === user\.id/);
  assert.match(src, /known\?\.userId === user\.id/);
  assert.match(src, /w\.userId !== userId/);
});

test("Pay Rent only pays from an account still on the list, and asks again after a change in Wallet", () => {
  assert.match(read("RentPaymentScreen.jsx"), /methods\.some\(m => m\.stripe_payment_method_id === prev\) \? prev : onlyMethodId\(methods\)/);
  assert.equal(read("Wallet.jsx").match(/^\s+forgetPayMethods\(\);/gm).length, 3);
});
