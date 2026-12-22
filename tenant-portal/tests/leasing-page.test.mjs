// The landlord Leasing page loads its prospects with one query. units has no address column (addresses live on
// properties), and asking for one made PostgREST refuse the whole query, so the page showed an error and no
// prospects (reproduced on the local stack: "column units_1.address does not exist").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/LandlordLeasing.jsx", import.meta.url), "utf8");

test("Leasing asks units only for columns that exist", () => {
  const m = src.match(/unit:units\(([^)]*)\)/);
  assert.ok(m, "the prospect query embeds the unit");
  const cols = m[1].split(",").map((c) => c.trim());
  assert.deepEqual(cols, ["id", "unit_number"]);
  assert.doesNotMatch(src, /lead\.unit\.address/);
});
