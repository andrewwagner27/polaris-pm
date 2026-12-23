// The Maintenance page's counts, dates and labels (src/lib/maintenanceView.js) and how the page uses them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agoLabel, categoryLabel, parseCost, resolvedByMonth, resolvedOn, ticketGroup } from "../src/lib/maintenanceView.js";

const now = new Date(2026, 11, 22, 12);
const page = readFileSync(new URL("../src/LandlordMaintenance.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a ticket resolved without a resolved date still counts in its month", () => {
  const old = { status: "resolved", resolved_at: null, updated_at: new Date(2026, 11, 21).toISOString() };
  assert.equal(resolvedOn(old).getDate(), 21);
  assert.equal(resolvedOn({ ...old, status: "open" }), null);
  assert.equal(resolvedOn({ status: "resolved" }), null);
  const months = resolvedByMonth([old, { status: "resolved", resolved_at: new Date(2026, 9, 3).toISOString(), updated_at: now.toISOString() }], now);
  assert.deepEqual(months.map((m) => [m.label, m.count]), [["Jul", 0], ["Aug", 0], ["Sep", 0], ["Oct", 1], ["Nov", 0], ["Dec", 1]]);
  assert.deepEqual(resolvedByMonth([], new Date(2027, 1, 2)).map((m) => m.label), ["Sep", "Oct", "Nov", "Dec", "Jan", "Feb"]);
});

test("resolving a ticket records when, and logging a cost leaves the dates alone", () => {
  assert.match(page, /resolved_at: newStatus === "resolved" \? now : null/);
  assert.match(page, /from\("maintenance_private"\)\.upsert\(\[\{ request_id: id, cost,/);
});

test("every ticket is waiting on exactly one side", () => {
  assert.equal(ticketGroup({ status: "open" }), "you");
  assert.equal(ticketGroup({ status: "open", vendor_name: "Sample Co" }), "contractor");
  assert.equal(ticketGroup({ status: "in_progress" }), "contractor");
  assert.equal(ticketGroup({ status: "quote_submitted" }), "you");
  assert.equal(ticketGroup({ status: "pending_review" }), "you");
  assert.equal(ticketGroup({ status: "resolved" }), "resolved");
});

test("ages, categories and typed costs", () => {
  const ago = (h) => agoLabel(new Date(now - h * 3.6e6).toISOString(), now);
  assert.deepEqual([ago(0.2), ago(3), ago(72), ago(24 * 35), agoLabel(null, now)], ["just now", "3h ago", "3d ago", "5wk ago", "—"]);
  assert.deepEqual(["hvac", "plumbing", "pest_control", "other", null].map(categoryLabel), ["HVAC", "Plumbing", "Pest control", "", ""]);
  assert.deepEqual(parseCost("$1,250.50"), { ok: true, value: 1250.5 });
  assert.deepEqual(parseCost(" "), { ok: true, value: null });
  for (const bad of ["-5", "abc", "1.234", "1e5"]) assert.equal(parseCost(bad).ok, false, bad);
});

test("with one property the page names it, like the top bar", () => {
  assert.match(page, /const only = scopeAll && options\.length === 1 \? options\[0\] : null;/);
});
