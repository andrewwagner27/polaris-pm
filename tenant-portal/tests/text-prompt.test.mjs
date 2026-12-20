// The one-time "Want texts?" question: who is asked, and the consent rules it relies on. Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldAskAboutTexts } from "../src/lib/textPrompt.js";

const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const row = { id: "t1", phone: "(614) 555-0127", sms_consent: false, sms_consent_method: null };

test("only tenants who never answered are asked", () => {
  assert.equal(shouldAskAboutTexts(row), true);
  for (const change of [{ sms_consent: true, sms_consent_method: "onboarding" }, { sms_consent_method: "tenant-settings" }, { sms_consent_method: "sms-stop" }, { phone: "" }, { phone: null }, { phone: "555" }, { id: null }])
    assert.equal(shouldAskAboutTexts({ ...row, ...change }), false, JSON.stringify(change));
  assert.equal(shouldAskAboutTexts(null), false);
});

test("the question carries the same terms as setup, saves only on a tap, and is on the home screen", () => {
  const card = src("src/TextAlertsPrompt.jsx");
  const terms = "I agree to optional Modus text alerts about new messages, maintenance updates and rent reminders at this mobile number. Frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for help.";
  assert.ok(src("src/TenantOnboarding.jsx").includes(terms)); assert.ok(card.includes(terms));
  assert.match(card, /href="\/privacy"/); assert.match(card, /href="\/terms"/);
  assert.doesNotMatch(card, /useEffect/);
  assert.match(src("src/HomeDashboard.jsx"), /<TextAlertsPrompt key=\{tenant\.id\} row=\{tenant\.raw\}\/>/);
  assert.match(src("docs/sms-review/consent.html"), /Resident home screen/);
});
