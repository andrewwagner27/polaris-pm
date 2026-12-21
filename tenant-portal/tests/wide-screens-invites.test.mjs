// Big monitors and the manager invitation list (2026-12-21).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("landlord pages fill wide screens instead of stopping at 1440px", () => {
  const css = read("src/index.css");
  assert.match(css, /\.m-page \{ padding: 28px 32px; max-width: 1440px; \}/, "normal screens keep the 1440px page");
  assert.match(css, /@media \(min-width: 1800px\) \{ \.m-page \{ max-width: none; \} \}/, "wide screens use the full width");
  const snap = read("src/FinancialSnapshot.jsx");
  assert.match(snap, /@media \(min-width: 1800px\) \{ \.fo-wrap \{ max-width: none !important; \} \}/);
  assert.match(snap, /className="fo-wrap" style=\{\{ maxWidth: 1240/);
});

test("Pending Invitations lists only invitations that can still be used", () => {
  const s = read("src/LandlordSettings.jsx");
  assert.match(s, /const pendingInvites = invitations\.filter\(\(inv\) => inv\.status === "pending" && new Date\(inv\.expires_at\) > new Date\(\)\);/);
  assert.match(s, /pendingInvites\.map\(\(inv, i\)/);
  assert.doesNotMatch(s, /\) : invitations\.map\(/, "the full history is no longer listed");
  assert.match(s, /for \(const inv of invitations\) \{\n    if \(inv\.status === "accepted"/, "managers are still found from the full list");
});
