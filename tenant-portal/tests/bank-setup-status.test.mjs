import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = stripTypeScriptTypes(readFileSync(new URL("../supabase/functions/create-setup-intent/index.ts", import.meta.url), "utf8")
  .replace(/^import .+\r?\n/gm, ""));
const owned = { id: "t1", user_id: "resident" };
const attempt = { stripe_setup_intent_id: "seti_1", stripe_customer_id: "cus_1" };

test("upgraded databases get the unique index required by the verified bank save", () => {
  const migration = (name) => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), "utf8")
    .replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
  const save = migration("20261215000100_resumable_ach_verification");
  const upgrade = migration("20261215000200_ensure_bank_method_unique");
  assert.match(save, /ON CONFLICT \(stripe_payment_method_id\) DO NOTHING/i);
  assert.match(upgrade, /CREATE UNIQUE INDEX IF NOT EXISTS \w+ ON public\.tenant_payment_methods \(stripe_payment_method_id\);/i);
});
function world({ tenant = owned, intent, attempts = [attempt], saveError = null }) {
  const calls = [];
  const admin = {
    from(table) {
      const query = {
        select: () => query, is: () => query, not: () => query, order: () => query,
        eq: (field, value) => { calls.push([table, field, value]); return query; },
        update: (row) => { calls.push(["stage", row.stage]); return query; },
        maybeSingle: async () => ({ data: table === "tenants" ? tenant : null }),
        limit: () => query,
        then: (resolve) => resolve({ data: attempts }),
      };
      return query;
    },
    rpc: async (name, args) => {
      calls.push([name, args]);
      return { data: saveError ? null : { stripe_payment_method_id: args.p_method }, error: saveError };
    },
  };
  let handler;
  new Function("serve", "adminClient", "corsHeaders", "getCaller", "json", "Deno", "fetch", source)(
    (fn) => { handler = fn; },
    () => admin,
    () => ({}),
    async () => ({ user: { id: "resident" } }),
    (_req, data, status) => Response.json(data, { status }),
    { env: { get: () => "stripe-test-key" } },
    async (url) => { calls.push(["stripe", String(url)]); return Response.json(intent); },
  );
  return {
    calls,
    check: () => handler(new Request("https://local.test/", { method: "POST", body: JSON.stringify({ action: "status", tenant_id: "t1" }) })),
  };
}

const stripeIntent = { customer: "cus_1", metadata: { tenant_id: "t1" } };

test("only the linked resident can retrieve a bank setup", async () => {
  const w = world({ tenant: { ...owned, user_id: "another-resident" } });
  assert.equal((await w.check()).status, 403);
  assert.equal(w.calls.some(([kind]) => kind === "stripe"), false);
});

test("microdeposit verification can resume without inserting an active payment method", async () => {
  const verificationUrl = "https://payments.stripe.com/verify/test";
  const w = world({ intent: { ...stripeIntent, status: "requires_action", next_action: {
    type: "verify_with_microdeposits", verify_with_microdeposits: { hosted_verification_url: verificationUrl },
  } } });
  assert.deepEqual(await (await w.check()).json(), { status: "pending", verificationUrl });
  assert.equal(w.calls.some(([kind]) => kind === "save_verified_tenant_bank"), false);
  assert.ok(w.calls.some(([table, column, value]) => table === "tenant_bank_setup_attempts" && column === "user_id" && value === "resident"));
});

test("only a successful Stripe setup for the expected tenant, customer and mandate can be saved", async () => {
  const verified = { ...stripeIntent, status: "succeeded", mandate: "mandate_1", payment_method: {
    id: "pm_1", customer: "cus_1", type: "us_bank_account", us_bank_account: { bank_name: "Test Bank", last4: "1234" },
  } };
  const w = world({ intent: verified });
  assert.equal((await (await w.check()).json()).status, "linked");
  assert.equal(w.calls.find(([kind]) => kind === "save_verified_tenant_bank")[1].p_method, "pm_1");
  for (const intent of [{ ...verified, mandate: null }, { ...verified, customer: "cus_other" }, { ...verified, metadata: { tenant_id: "other" } }]) {
    const reject = world({ intent });
    assert.equal((await reject.check()).status, 400);
    assert.equal(reject.calls.some(([kind]) => kind === "save_verified_tenant_bank"), false);
  }
});

test("a failed method save is retryable and kept separate from verification failures", async () => {
  const w = world({ saveError: { code: "test" }, intent: { ...stripeIntent, status: "succeeded", mandate: "mandate_1", payment_method: {
    id: "pm_1", customer: "cus_1", type: "us_bank_account", us_bank_account: { bank_name: "Test Bank", last4: "1234" },
  } } });
  assert.equal((await (await w.check()).json()).retryable, true);
  assert.ok(w.calls.some(([kind, stage]) => kind === "stage" && stage === "save_failed"));
});
