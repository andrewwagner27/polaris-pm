// Insurance & taxes page helpers (src/lib/propertyBills.js) and wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { billRowFromForm, dueStatus, coverageStatus } from "../src/lib/propertyBills.js";

const base = { property_id: "p1", kind: "insurance", name: "Building insurance", provider: " Acme ", reference: "", amount: "2,400.50", next_due: "2027-03-01", frequency: "annual", coverage_ends: "2027-03-01", pay_url: "", notes: "" };

test("the form becomes a clean row", () => {
  const { row, error } = billRowFromForm(base);
  assert.equal(error, undefined);
  assert.deepEqual(row, { property_id: "p1", kind: "insurance", name: "Building insurance", provider: "Acme", reference: null, amount_cents: 240050,
    next_due: "2027-03-01", frequency: "annual", coverage_ends: "2027-03-01", pay_url: null, notes: null });
  assert.equal(billRowFromForm({ ...base, kind: "property_tax" }).row.coverage_ends, null, "coverage dates only for insurance");
  assert.equal(billRowFromForm({ ...base, amount: "" }).row.amount_cents, null, "amount is optional");
});

test("plain-words errors", () => {
  assert.match(billRowFromForm({ ...base, property_id: "" }).error, /property/);
  assert.match(billRowFromForm({ ...base, name: "  " }).error, /name/);
  assert.match(billRowFromForm({ ...base, amount: "abc" }).error, /amount/);
  assert.match(billRowFromForm({ ...base, next_due: "" }).error, /due date/);
  assert.match(billRowFromForm({ ...base, pay_url: "http://pay.example.com" }).error, /https/);
  assert.match(billRowFromForm({ ...base, pay_url: "javascript:alert(1)" }).error, /https/);
  assert.match(billRowFromForm({ ...base, frequency: "weekly" }).error, /often/);
});

test("due and coverage labels", () => {
  const t = "2026-12-22";
  assert.deepEqual(dueStatus({ next_due: "2026-12-20" }, t), { text: "Overdue by 2 days", tone: "red" });
  assert.deepEqual(dueStatus({ next_due: "2026-12-22" }, t), { text: "Due today", tone: "red" });
  assert.deepEqual(dueStatus({ next_due: "2026-12-23" }, t), { text: "Due in 1 day", tone: "red" });
  assert.deepEqual(dueStatus({ next_due: "2027-01-10" }, t), { text: "Due in 19 days", tone: "amber" });
  assert.deepEqual(dueStatus({ next_due: "2027-06-01" }, t), { text: "Due Jun 1, 2027", tone: "muted" });
  assert.equal(coverageStatus({ kind: "property_tax", coverage_ends: "2027-01-01" }, t), null);
  assert.deepEqual(coverageStatus({ kind: "insurance", coverage_ends: "2026-12-01" }, t), { text: "Coverage ended Dec 1, 2026", tone: "red" });
  assert.deepEqual(coverageStatus({ kind: "insurance", coverage_ends: "2027-01-05" }, t), { text: "Coverage ends in 14 days", tone: "amber" });
});

test("the page is reachable from the Money menu and pays only through the database function", () => {
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/LandlordLayout.jsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/LandlordBills.jsx", import.meta.url), "utf8");
  assert.match(app, /path="\/landlord\/bills"\s+element=\{<LandlordBills\/>\}/);
  assert.match(menu, /label: "Insurance & taxes", path: "\/landlord\/bills"/);
  assert.match(page, /rpc\("property_bill_mark_paid"/);
  assert.doesNotMatch(page, /from\("expenses"\)/, "the expense is written by the database function, not the browser");
  assert.match(page, /rel="noopener noreferrer"/);
});
