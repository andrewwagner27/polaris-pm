// Setup saves ("Your info", "Emergency contact"): temporary failures are retried, and a lasting one tells the tenant
// what happened instead of "Edge Function returned a non-2xx status code".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { saveTenantDetails } from "../src/lib/onboardingSave.js";

console.error = () => {};
const json = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ok = json(200, { ok: true });
const offline = () => { throw new TypeError("Load failed"); };

// The real supabase-js client with only the network faked, so its real error objects are exercised.
function setup(answers, { refreshWorks = true } = {}) {
  const calls = [], sleeps = []; let refreshes = 0;
  const client = createClient("http://modus.test", "anon", { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => { calls.push(JSON.parse(init.body)); return answers[Math.min(calls.length, answers.length) - 1](); } } });
  client.auth.refreshSession = async () => { refreshes++; return { error: refreshWorks ? null : new Error("expired") }; };
  const save = () => saveTenantDetails(client, { tenant_id: "t1", name: "Sample" }, { sleep: async (ms) => { sleeps.push(ms); } });
  return { save, calls, sleeps, refreshes: () => refreshes };
}

test("a save that works is sent once", async () => {
  const s = setup([ok]); await s.save();
  assert.deepEqual(s.calls, [{ tenant_id: "t1", name: "Sample" }]);
});

test("a server hiccup or dropped connection is retried with the same values", async () => {
  for (const failure of [json(503, {}), json(500, { error: "x" }), json(429, {}), offline]) {
    const s = setup([failure, ok]); await s.save();
    assert.equal(s.calls.length, 2); assert.deepEqual(s.calls[0], s.calls[1]); assert.deepEqual(s.sleeps, [600]);
  }
});

test("gives up after three tries, with a code the manager can use", async () => {
  const s = setup([json(503, {})]);
  await assert.rejects(s.save(), /on our side.*code: 503/);
  assert.equal(s.calls.length, 3);
  await assert.rejects(setup([offline]).save(), /couldn’t reach Modus/);
});

test("an expired sign-in is refreshed once, then explained", async () => {
  const fixed = setup([json(401, {}), ok]); await fixed.save(); assert.equal(fixed.refreshes(), 1);
  const still = setup([json(401, {})]); await assert.rejects(still.save(), /sign-in has expired/);
  assert.equal(still.calls.length, 2); assert.equal(still.refreshes(), 1);
  const dead = setup([json(401, {})], { refreshWorks: false }); await assert.rejects(dead.save(), /sign-in has expired/);
  assert.equal(dead.calls.length, 1);
});

test("refusals are not repeated, and raw server text is never shown", async () => {
  for (const [status, re] of [[403, /doesn’t match your account/], [404, /doesn’t match your account/]]) {
    const s = setup([json(status, { error: "Not authorized for this tenant" })]);
    await assert.rejects(s.save(), re); assert.equal(s.calls.length, 1);
  }
  const phone = setup([json(500, { error: "Enter a valid US or Canadian phone number." })]);
  await assert.rejects(phone.save(), /^Error: Enter a valid US or Canadian phone number\.$/); assert.equal(phone.calls.length, 1);
  await assert.rejects(setup([json(500, { error: 'relation "secret" does not exist' })]).save(), (e) => !/secret|relation|non-2xx/.test(e.message));
});

test("both setup steps save this way", () => {
  const src = readFileSync(new URL("../src/TenantOnboarding.jsx", import.meta.url), "utf8");
  assert.equal((src.match(/await saveTenantDetails\(supabase, /g) || []).length, 2);
  assert.doesNotMatch(src, /invoke\("update-tenant-onboarding"/);
});
