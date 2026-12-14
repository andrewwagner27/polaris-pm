// The verified emergency numbers: what tenants see, and what the AI adds to an emergency reply.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { emergencyNumbersFor, telHref } from "../src/lib/emergencyNumbers.js";
import { contactsFromEnv, formatContacts } from "../api/_lib/emergencyContacts.js";
import { applySafetyOverrides } from "../api/_lib/aiSafety.js";
import { buildTenantProfile } from "../src/tenantProfile.js";

const CLIFTON = "8421f3eb-49c1-426b-941b-0b1bfc0e752c", OTHER = "11111111-1111-4111-8111-111111111111";
const reply = (message, propertyId) => applySafetyOverrides({ tier: "TIER3_MAINTENANCE", category: "PLUMBING", urgency: "LOW", tenant_reply: "", escalate_to_landlord: false }, message,
  { contactsFor: (kind) => contactsFromEnv({ propertyId, kind }, {}) }).tenant_reply;

test("12009 Clifton has gas, plumbing, power and police numbers, each with the day it was checked", () => {
  const list = emergencyNumbersFor(CLIFTON);
  assert.deepEqual(list.map((n) => [n.service, n.phone]), [["gas_utility", "1-877-542-2630"], ["plumbing", "216-912-0251"], ["power_outage", "1-888-544-4877"], ["police", "216-521-6773"]]);
  for (const n of list) { assert.match(n.verified_on, /^\d{4}-\d{2}-\d{2}$/); assert.equal(n.phone.replace(/\D/g, "").replace(/^1/, "").length, 10); }
  assert.equal(telHref("1-877-542-2630"), "tel:18775422630");
});
test("another property never gets Lakewood's numbers", () => {
  assert.deepEqual(emergencyNumbersFor(OTHER), []);
  assert.doesNotMatch(reply("Water is pouring through my ceiling", OTHER), /216-912-0251/);
});
test("the AI gives the plumber for a flood and the gas line for a gas smell, after the safety steps", () => {
  const flood = reply("Water is pouring through my ceiling", CLIFTON), gas = reply("I smell gas in my kitchen", CLIFTON);
  assert.match(flood, /Roto-Rooter Lakewood\): 216-912-0251/); assert.doesNotMatch(flood, /Enbridge/);
  assert.match(gas, /Enbridge Gas Ohio\): 1-877-542-2630/);
  assert.ok(gas.indexOf("leave the building now") < gas.indexOf("1-877-542-2630"));
});
test("who pays is shown with the plumber on the tenant page, and the AI never states it", () => {
  const plumber = emergencyNumbersFor(CLIFTON).find((n) => n.service === "plumbing");
  assert.match(plumber.cost, /Management pays when the building’s plumbing fails\. You pay if you, your household or a guest caused/);
  assert.deepEqual(emergencyNumbersFor(CLIFTON).filter((n) => n.cost).length, 1);
  assert.doesNotMatch(reply("Water is pouring through my ceiling", CLIFTON), /pays|you pay|caused/i);
});
test("a fire gets 911 only, and a slow drip gets no emergency number", () => {
  assert.match(reply("There is a fire in my kitchen", CLIFTON), /911/);
  assert.doesNotMatch(reply("There is a fire in my kitchen", CLIFTON), /216-|877-/);
  assert.doesNotMatch(reply("My faucet has a slow drip", CLIFTON), /216-912-0251/);
});
test("an EMERGENCY_CONTACTS entry for the property replaces the built-in list", () => {
  const env = { EMERGENCY_CONTACTS: JSON.stringify({ [CLIFTON]: [{ service: "plumbing", name: "Acme", phone: "216-555-0100", verified_on: "2026-12-14", tenant_may_call: true }] }) };
  assert.match(formatContacts(contactsFromEnv({ propertyId: CLIFTON, kind: "water" }, env)), /Acme/);
  assert.deepEqual(contactsFromEnv({ propertyId: CLIFTON, kind: "gas" }, env), []);
});
test("tenants see the card on Maintenance and on New request, for their own property", () => {
  for (const f of ["TenantMaintenanceList", "MaintenanceRequestForm"]) assert.match(fs.readFileSync(new URL(`../src/${f}.jsx`, import.meta.url), "utf8"), /<EmergencyNumbers[^>]*propertyId=\{tenant\?\.property_id\}/);
  assert.equal(buildTenantProfile({ authUser: { id: "a" }, unitData: { property_id: CLIFTON, properties: { id: CLIFTON, name: "x" } } }).property_id, CLIFTON);
});
