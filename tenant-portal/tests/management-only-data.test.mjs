// Release 2: safety wording can't be removed (F-07), private and household chats stay apart (F-29), private notes live
// outside the tenant's row (F-05). Pure rules and source checks; the access rules themselves are proven on the local stack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { applySafetyOverrides, finishReply, EMERGENCY_FALLBACK } from "../api/_lib/aiSafety.js";
import { requiresEscalation, ESCALATION_NOTICE } from "../src/lib/aiAuthorityGuard.js";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const model = (tenant_reply, over = {}) => ({ tier: "TIER3_MAINTENANCE", urgency: "LOW", tenant_reply, ...over });

test("blocking the AI's words never removes the fixed safety steps", () => {
  const c = applySafetyOverrides(model("You will get a refund."), "I smell gas in my kitchen");
  const blocked = requiresEscalation(c.model_reply);
  assert.ok(blocked);
  const said = finishReply(c, blocked, ESCALATION_NOTICE);
  assert.ok(said.startsWith("If you smell gas: leave the building now.")); assert.match(said, /call 911/); assert.ok(said.endsWith(ESCALATION_NOTICE)); assert.doesNotMatch(said, /refund/);
});
test("nothing blocked: the reply is unchanged", () => {
  const c = applySafetyOverrides(model("Management has been told."), "I smell gas in my kitchen");
  assert.equal(finishReply(c, null, ESCALATION_NOTICE), c.tenant_reply); assert.match(c.tenant_reply, /Management has been told\.$/);
  assert.equal(finishReply(model("Hello!"), null, ESCALATION_NOTICE), "Hello!");
});
test("an emergency only the model saw keeps the 911 line; an ordinary blocked reply gets only the notice", () => {
  assert.ok(finishReply(model("x", { tier: "TIER1_EMERGENCY" }), {}, ESCALATION_NOTICE).startsWith(EMERGENCY_FALLBACK));
  assert.equal(finishReply(model("x"), {}, ESCALATION_NOTICE), ESCALATION_NOTICE);
});
test("a promise next to a refusal is still stopped", () => {
  assert.ok(requiresEscalation("I can't waive the fee, but I'll take $50 off your rent.")); assert.equal(requiresEscalation("I can’t waive the late fee."), null);
});
test("the assistant reads only the conversation it answers", () => {
  const s = read("api/classify-and-route.js");
  assert.match(s, /sourceLeaseId \? history\.eq\("lease_id", sourceLeaseId\) : history\.eq\("tenant_id", tenant_id\)\.is\("lease_id", null\)/);
  assert.match(s, /formatThreadContext\(\(threadMessages/); assert.doesNotMatch(s, /formatThreadContext\(\(ownMessages/);
});
test("no page writes private notes or entry instructions where a tenant can read them", () => {
  for (const f of readdirSync(new URL("../src", import.meta.url)).filter((x) => x.endsWith(".jsx"))) {
    const s = read(`src/${f}`);
    assert.doesNotMatch(s, /from\("tenants"\)\s*\.(?:update|insert)\(\{[^}]*\b(?:notes|eviction_watch)\b/, f);
    assert.doesNotMatch(s, /from\("units"\)[^;]*entry_instructions/, f);
  }
  assert.match(read("src/LandlordTenantDetail.jsx"), /from\("tenant_private"\)\.upsert/);
});
test("the migration checks every copy before clearing, and only the owner can read notes", () => {
  const s = read("supabase/migrations/STAGED_20261225000000_management_only_data.sql");
  assert.ok(s.indexOf("did not copy") < s.indexOf("update tenants set notes = null, eviction_watch = false, eviction_flagged_at = null where notes"));
  assert.match(s, /policy tenant_private_owner on public\.tenant_private for all to authenticated using \(is_landlord\(\)\) with check \(is_landlord\(\)\)/);
  assert.doesNotMatch(s, /drop column|delete from|drop table/i);
});
