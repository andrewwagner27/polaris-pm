import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectBankSetup, confirmBankSetup, checkBankSetup } from "../src/lib/bankLink.js";

function world({ collect, confirm, status }) {
  const calls = [];
  const supabase = {
    functions: { invoke: async (_name, { body }) => {
      calls.push(body);
      if (body.action === "status") return { data: status };
      if (body.action === "record_stage") return { data: { status: "recorded" } };
      return { data: { client_secret: "cs", setup_intent_id: "seti_1" } };
    } },
  };
  const stripe = {
    collectBankAccountForSetup: async () => collect,
    confirmUsBankAccountSetup: async () => confirm,
  };
  const input = { stripe, supabase, tenantId: "t1", name: "A Person", email: "a@example.test" };
  return { calls, collect: () => collectBankSetup(input), confirm: () => confirmBankSetup({ ...input, intentId: "seti_1", clientSecret: "cs" }), check: () => checkBankSetup(supabase, "t1") };
}

test("closing bank collection leaves the account unlinked and records the last stage", async () => {
  for (const setupIntent of [{ status: "requires_payment_method" }, { status: "canceled" }, undefined]) {
    const w = world({ collect: { setupIntent } });
    assert.deepEqual(await w.collect(), { status: "cancelled" });
    assert.equal(w.calls[0].workflow, "resumable");
    assert.deepEqual(w.calls[1], { action: "record_stage", tenant_id: "t1", setup_intent_id: "seti_1", stage: "collection_closed" });
  }
});

test("collection awaits explicit authorization before confirming", async () => {
  const w = world({ collect: { setupIntent: { status: "requires_confirmation", payment_method: { us_bank_account: { last4: "1234" } } } } });
  assert.deepEqual(await w.collect(), { status: "authorize", intentId: "seti_1", clientSecret: "cs", last4: "1234" });
  assert.equal(w.calls.length, 1);
});

test("manual verification is pending, and a returning resident checks the attempt on the server", async () => {
  const pending = { status: "pending", verificationUrl: "https://payments.stripe.com/verify/test" };
  const w = world({ confirm: { setupIntent: { status: "requires_action" } }, status: pending });
  assert.deepEqual(await w.confirm(), pending);
  assert.equal(w.calls[0].setup_intent_id, "seti_1");
  assert.deepEqual(await w.check(), pending);
  assert.equal(w.calls[1].setup_intent_id, undefined);
});

test("a successful Stripe confirmation is not shown as linked unless the server saved it", async () => {
  const failed = world({ confirm: { setupIntent: { status: "succeeded" } }, status: { status: "error", message: "Save failed" } });
  assert.equal((await failed.confirm()).status, "check_again");
  const method = { stripe_payment_method_id: "pm_1", bank_name: "Test Bank", last4: "6789" };
  const saved = world({ confirm: { setupIntent: { status: "succeeded" } }, status: { status: "linked", method } });
  assert.deepEqual(await saved.confirm(), { status: "linked", method });
});

test("onboarding can continue with verification in progress and all bank entry points share one flow", () => {
  const read = (f) => readFileSync(new URL("../src/" + f, import.meta.url), "utf8");
  assert.match(read("TenantOnboarding.jsx"), /disabled=\{loading \|\| \(!bankLinked && !pending\)\}/);
  for (const screen of ["TenantOnboarding.jsx", "Wallet.jsx", "RentPaymentScreen.jsx"]) {
    assert.match(read(screen), /<BankAccountSetup/);
    assert.doesNotMatch(read(screen), /collectBankAccountForSetup/);
  }
});
