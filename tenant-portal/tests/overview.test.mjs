// Landlord Overview: comparisons come from real records only, and the light theme stays readable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { billedRent, receivedOn, monthChoices, viewDate, rentPace, ticketTrend, leaseEnds } from "../src/lib/overview.js";
import { THEMES, themeMode } from "../src/lib/landlordTheme.js";
import { contrast } from "../src/lib/tokens.js";
import { notifyStatusLabel } from "../src/lib/notifyStatus.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const NOW = new Date(2026, 11, 22, 12);
const paid = (amount_cents, y, m, d, category = "rent") => ({ amount_cents, status: "paid", category, paid_at: new Date(y, m, d, 12).toISOString() });

test("the month picker offers this month and the last one only", () => {
  assert.deepEqual(monthChoices(NOW).map((m) => m.key), ["2026-12", "2026-11"]);
  assert.deepEqual(monthChoices(new Date(2027, 0, 31, 12)).map((m) => m.key), ["2027-01", "2026-12"]);
  assert.equal(viewDate(null, NOW), NOW);
  assert.equal(viewDate("2020-01", NOW), NOW);
  assert.equal(viewDate("2026-11", NOW).getMonth(), 10);
});

test("rent pace compares with the same day last month, and is absent when last month has no rent", () => {
  assert.equal(rentPace([paid(100000, 2026, 11, 3)], NOW), null);
  assert.equal(rentPace([paid(5000, 2026, 10, 3, "late_fee"), paid(100000, 2026, 11, 3)], NOW), null, "a fee is not rent");
  assert.equal(rentPace([paid(150000, 2026, 11, 3), paid(100000, 2026, 10, 5), paid(90000, 2026, 10, 28)], NOW), 50000);
});

test("a month's rent is what was billed for it, whenever it was paid", () => {
  const r = (category, amountCents, openCents = 0, processingCents = 0, month = "2026-12") => ({ month, category, amountCents, openCents, processingCents, appliedCents: amountCents - openCents });
  // One tenant paid in November, one pays parking separately, one was billed less than the rent on file: all paid up.
  const all = billedRent([r("Rent", 121000), r("Rent", 129500), r("Parking", 5000), r("Rent", 125000), r("Late Fee", 5000, 5000), r("Rent", 130000, 130000, 0, "2027-01")], "2026-12");
  assert.deepEqual([all.scheduledCents, all.collectedCents, all.remaining, all.pct], [380500, 380500, 0, 100]);
  const part = billedRent([r("Rent", 100000), r("Rent", 100000, 60000), r("Rent", 100000, 100000, 100000)], "2026-12");
  assert.deepEqual([part.collectedCents, part.processingCents, part.remaining, part.pct], [140000, 100000, 60000, 80]);
  assert.equal(billedRent([r("Rent", 100000000), r("Rent", 100, 100)], "2026-12").pct, 99, "never 100% while something is open");
  assert.equal(billedRent([r("Parking", 5000)], "2026-12"), null);
  assert.equal(billedRent(null, "2026-12"), null);
});

test("the Overview reads bills through this month only, so a credit for a later month stays there", () => {
  assert.match(read("src/LandlordDashboard.jsx"), /fetchCharges\(supabase, \{[^\n]*today, asOf \}\)/);
});

test("a bare paid date stays on its own day", () => {
  assert.deepEqual([receivedOn({ paid_at: "2026-11-01T00:00:00+00:00" }).getMonth(), receivedOn({ paid_at: "2026-11-01T00:00:00+00:00" }).getDate()], [10, 1]);
  assert.equal(receivedOn({ paid_at: "2026-12-02T17:00:00+00:00" }).toISOString(), "2026-12-02T17:00:00.000Z");
});

test("maintenance trend counts requests per week and averages only closed ones", () => {
  const at = (days) => new Date(NOW - days * 864e5).toISOString();
  const t = ticketTrend([{ status: "open", created_at: at(1) }, { status: "resolved", created_at: at(10), resolved_at: at(8) }, { status: "resolved", created_at: at(80), resolved_at: at(76) }], NOW);
  assert.deepEqual(t.counts, [0, 0, 0, 0, 0, 0, 1, 1]);
  const last = t.weeks.at(-1);
  assert.deepEqual([last.from.getDate(), last.to.getDate(), last.tickets.length], [16, 22, 1], "the hover shows the week's dates and its requests");
  assert.deepEqual(ticketTrend([{ status: "open", created_at: new Date(2026, 11, 16, 0, 5).toISOString() }, { status: "open", created_at: new Date(2026, 11, 15, 23, 55).toISOString() }], NOW).counts.slice(-2), [1, 1], "a request counts in the week its date falls in");
  assert.ok(Math.abs(t.avgDays - 3) < 1e-9);
  assert.equal(ticketTrend([], NOW).avgDays, null);
});

test("housemates on one lease count once; past and missing end dates are left out", () => {
  const u = (n) => ({ unit_number: n });
  const e = leaseEnds([{ unit_id: "a", lease_end: "2027-01-10", units: u("3") }, { unit_id: "a", lease_end: "2027-01-10", units: u("3") },
    { unit_id: "b", lease_end: "2026-12-24", units: u("5") }, { unit_id: "c", lease_end: "2026-11-30", units: u("6") }, { unit_id: "d", lease_end: null }], NOW);
  assert.deepEqual(e.map((x) => x.unit), ["5", "3"]);
});

test("light is the default, and its text is readable (AA) on every surface", () => {
  assert.equal(themeMode, "light");
  const L = THEMES.light;
  for (const fg of ["text", "textSub", "textMuted", "gold", "action", "blue", "green", "red", "amber"])
    for (const bg of ["bg", "rail", "surface", "raised"]) assert.ok(contrast(L[fg], L[bg]) >= 4.5, `${fg} on ${bg} = ${contrast(L[fg], L[bg]).toFixed(2)}`);
  for (const [fg, bg] of [["green", "greenSoft"], ["amber", "amberSoft"], ["red", "redSoft"], ["onPrimary", "primary"], ["onGold", "gold"], ["onPrimary", "green"], ["onPrimary", "blue"], ["onPrimary", "amber"], ["onPrimary", "red"], ["onPrimary", "textMuted"]]) assert.ok(contrast(L[fg], L[bg]) >= 4.5, `${fg} on ${bg}`);
  assert.deepEqual(Object.keys(L).sort(), Object.keys(THEMES.dark).filter((k) => k in L).sort(), "both themes define every colour");
});

test("landlord screens take their colours from the theme", () => {
  for (const f of readdirSync(new URL("../src/", import.meta.url)).filter((n) => /^Landlord.*\.jsx$/.test(n))) {
    assert.doesNotMatch(read(`src/${f}`), /const C = \{\s*bg:|DARK as C/, f);
  }
  assert.equal(notifyStatusLabel({ raw_openai_response: { notify: { status: "sent" } } }).color, "#72B02A", "the recap email keeps its own dark-theme colours");
});

test("Remind asks before it emails a tenant", () => {
  const src = read("src/LandlordDashboard.jsx");
  assert.match(src, /onClick=\{\(\) => go\("ask"\)\}>Remind/);
  assert.match(src, /onClick=\{send\}/);
});
