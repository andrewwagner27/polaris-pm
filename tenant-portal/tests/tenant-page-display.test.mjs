import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dateOnly, displayName, initialsOf, unitLine } from "../src/lib/tenantDisplay.js";

const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("tenant names are shown in title case, and mixed case is left alone", () => {
  assert.equal(displayName("sample person"), "Sample Person");
  assert.equal(displayName("ann o'neil-smith"), "Ann O'Neil-Smith");
  assert.equal(displayName("Pat McDonald"), "Pat McDonald");
  assert.equal(displayName("JO de la cruz"), "JO De La Cruz");
  assert.equal(displayName("amin and hannah"), "Amin and Hannah");
  assert.equal(displayName("Amin And hannah"), "Amin and Hannah");
  assert.equal(initialsOf("amin and hannah"), "AH");
  assert.equal(displayName(null), "");
  assert.equal(initialsOf("sample person"), "SP");
  assert.equal(initialsOf(""), "?");
});

test("the address is not repeated when the property is named after it", () => {
  assert.equal(unitLine({ name: "1 Sample St", address: "1 sample st " }, { unit_number: "2" }), "1 Sample St · Unit 2");
  assert.equal(unitLine({ name: "The Sample", address: "1 Sample St" }, { unit_number: "2" }), "The Sample · Unit 2 · 1 Sample St");
  assert.equal(unitLine(null, null), "— · Unit —");
});

test("a bank reminder is only drafted, and Archive still asks first", () => {
  const page = read("LandlordTenantDetail.jsx"), messages = read("LandlordMessages.jsx");
  assert.match(page, /onBankReminder=\{\(\)=>openMessages\(bankReminder\)\}/);
  assert.match(messages, /if \(location\.state\.draft\) setInput\(location\.state\.draft\)/);
  assert.match(page, /onArchive=\{\(\)=>setShowArchive\(true\)\}/);
});

test("a stored date stays on its own day and month", () => {
  const d = dateOnly("2027-01-01");
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [2027, 0, 1]);
  assert.doesNotMatch(read("LandlordTenantDetail.jsx"), /new Date\((expires|c\.start_date|c\.end_date|form\.lease_end)\)\.toLocale/);
});
