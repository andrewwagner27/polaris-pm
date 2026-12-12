// Closing Stripe's bank window must never count as a linked bank account (found in production 2026-12-12: onboarding
// showed "Bank account linked" after Cancel, with nothing saved).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { linkBankAccount } from "../src/lib/bankLink.js";

function world({ collect, confirm, saveError = null, info = null }) {
  const saved = [], calls = [];
  const q = { update: (v) => { calls.push(["update", v]); return q; }, eq: () => q, then: (res) => res({ error: null }) };
  const supabase = {
    functions: { invoke: async (name) => { calls.push([name]); return name === "create-setup-intent" ? { data: { client_secret: "cs", customer_id: "cus" } } : { data: info }; } },
    from: () => ({ ...q, upsert: async (row) => { if (!saveError) saved.push({ ...row }); return { error: saveError }; } }),
  };
  const stripe = {
    collectBankAccountForSetup: async () => collect,
    confirmUsBankAccountSetup: async () => { calls.push(["confirm"]); return confirm; },
  };
  return { saved, calls, run: () => linkBankAccount({ stripe, supabase, tenantId: "t1", name: "A", email: "a@example.test" }) };
}
const collected = { setupIntent: { status: "requires_confirmation" } };

test("closing the bank window is 'cancelled': nothing is confirmed or saved", async () => {
  for (const setupIntent of [{ status: "requires_payment_method" }, { status: "canceled" }, undefined]) {
    const w = world({ collect: { setupIntent } });
    assert.deepEqual(await w.run(), { status: "cancelled" });
    assert.equal(w.saved.length, 0);
    assert.ok(!w.calls.some(([c]) => c === "confirm"));
  }
});

test("a confirmed bank is linked, saved, and named from the server when Stripe returns only an id", async () => {
  const w = world({ collect: collected, confirm: { setupIntent: { status: "succeeded", payment_method: "pm_1" } }, info: { bank_name: "Test Bank", last4: "6789" } });
  const r = await w.run();
  assert.equal(r.status, "linked");
  assert.equal(r.method.bank_name, "Test Bank");
  assert.equal(r.method.last4, "6789");
  assert.equal(w.saved[0].stripe_payment_method_id, "pm_1");
});

test("anything short of a successful, saved account is an error, not linked", async () => {
  for (const o of [
    { collect: { error: { message: "x" } } },
    { collect: collected, confirm: { error: { message: "x" } } },
    { collect: collected, confirm: { setupIntent: { status: "requires_action", payment_method: "pm_1" } } },
    { collect: collected, confirm: { setupIntent: { status: "succeeded", payment_method: "pm_1" } }, saveError: { message: "x" } },
  ]) {
    const w = world(o);
    assert.equal((await w.run()).status, "error");
    assert.equal(w.saved.length, 0);
  }
});

test("onboarding needs a linked bank, and the payment screen stops waiting after a cancel", () => {
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const onboarding = read("TenantOnboarding.jsx");
  assert.doesNotMatch(onboarding, /still counts as initiated/);
  const step = onboarding.slice(onboarding.indexOf("function BankLinkStep"), onboarding.indexOf("export default function TenantOnboarding"));
  assert.doesNotMatch(step, /Skip/, "tenants cannot skip the bank step");
  assert.match(step, /onClick=\{onContinue\} disabled=\{loading \|\| \(!bankLinked && linkStep !== "linked"\)\}/);
  assert.match(read("App.jsx"), /meta\.invited && !meta\.onboarding_complete/, "opening the portal directly returns to setup");
  assert.match(read("RentPaymentScreen.jsx"), /No bank account was linked[^\n]*\n\s*setStep\("idle"\)/);
});
