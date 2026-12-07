// tests/db/payment-concurrency.e2e.mjs — the REAL create-payment-intent Edge Function (run under Deno) against
// real Auth + PostgREST + Postgres with the repo's payment functions; only api.stripe.com is faked
// (tests/db/e2e/edge/fake_stripe.ts honours Idempotency-Key like Stripe does).
// Run: tests/db/e2e-up.sh; node tests/db/e2e/gateway.mjs &; DENO_BIN=… node --test tests/db/payment-concurrency.e2e.mjs
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { psql, T, onboard, runEdge } from "./e2e/helpers.mjs";

const S = {};
const PM = {   // tenant -> saved bank accounts (pm id -> customer)
  maya: [["pm_maya", "cus_maya"]], noah: [["pm_noah", "cus_noah"]], sam: [["pm_sam", "cus_sam"], ["pm_sam_old", "cus_sam"]],
  ava: [["pm_ava", "cus_ava"]], ben: [["pm_ben", "cus_ben"]], cal: [["pm_cal", "cus_cal"]], fay: [["pm_fay", "cus_fay"], ["pm_fay2", "cus_fay"]],
};
const methods = Object.fromEntries(Object.values(PM).flat().map(([pm, cus]) => [pm, { customer: cus, last4: pm.slice(-4) }]));
const body = (who, amount, pm = PM[who][0][0], extra = {}) =>
  ({ tenant_id: T[who], amount_cents: amount, purpose: "rent", payment_method_id: pm, customer_id: PM[who].find((x) => x[0] === pm)?.[1] ?? "cus_x", ...extra });
const pay = (requests, delays = {}) => runEdge("create-payment-intent", { requests, methods, delays });
const req = (who, amount, pm, extra) => ({ token: S[who].token, body: body(who, amount, pm, extra) });
const pending = (tenantIds) => Number(psql(`select coalesce(sum(amount_cents),0) from payments where status='pending' and tenant_id in (${tenantIds.map((t) => `'${t}'`).join(",")})`));
const rows = (tenantIds) => Number(psql(`select count(*) from payments where tenant_id in (${tenantIds.map((t) => `'${t}'`).join(",")})`));

before(async () => {
  for (const [k, email, name] of [["maya", "maya@test.invalid", "Maya Shared"], ["noah", "noah@test.invalid", "Noah Shared"], ["sam", "sam@test.invalid", "Sam Solo"],
    ["ava", "ava@test.invalid", "Ava Three"], ["ben", "ben@test.invalid", "Ben Three"], ["cal", "cal@test.invalid", "Cal Three"], ["fay", "fay@test.invalid", "Fay Original"]]) {
    S[k] = await onboard(T[k], email, name);
    for (const [pm, cus] of PM[k]) psql(`insert into tenant_payment_methods (tenant_id, stripe_customer_id, stripe_payment_method_id, bank_name, last4, status)
      values ('${T[k]}', '${cus}', '${pm}', 'TEST BANK', '${pm.slice(-4)}', '${pm.endsWith("_old") ? "removed" : "active"}')`);
  }
});

describe("input and authorization are refused before Stripe is called", () => {
  test("zero, negative, fractional-cent, non-numeric, over-balance and missing-purpose amounts", async () => {
    const out = await pay([req("sam", 0), req("sam", -500), req("sam", 1234.5), req("sam", "12abc"), req("sam", 120001), req("sam", 120000, undefined, { purpose: undefined })]);
    assert.deepEqual(out.results.map((r) => r.status), [400, 400, 400, 400, 409, 400]);
    assert.equal(out.stripe.filter((c) => c.path === "/v1/payment_intents").length, 0, "no PaymentIntent for invalid input");
  });
  test("another tenant's id, a co-tenant's bank account, a removed bank account, an unrelated customer", async () => {
    const out = await pay([
      { token: S.maya.token, body: body("sam", 120000) },                                                       // Maya pays as Sam
      { token: S.noah.token, body: { ...body("noah", 100000), payment_method_id: "pm_maya", customer_id: "cus_maya" } },  // Noah uses Maya's bank
      req("sam", 120000, "pm_sam_old"),                                                                         // removed method
      { token: S.sam.token, body: { ...body("sam", 120000), customer_id: "cus_maya" } },                          // wrong customer
    ]);
    assert.deepEqual(out.results.map((r) => r.status), [403, 403, 403, 403]);
    assert.equal(out.stripe.filter((c) => c.path === "/v1/payment_intents").length, 0);
    assert.equal(rows([T.sam, T.maya, T.noah]), 0);
  });
});

describe("one tenant, repeated submission", () => {
  test("double-click: two identical concurrent requests make one charge and one record", async () => {
    const out = await pay([req("sam", 120000), req("sam", 120000)]);
    assert.ok(out.results.every((r) => r.status === 200 || r.status === 409), JSON.stringify(out.results));
    const pis = new Set(out.results.filter((r) => r.status === 200).map((r) => r.body.payment_intent_id));
    assert.equal(pis.size, 1, "one PaymentIntent");
    assert.equal(rows([T.sam]), 1, "one payments row");
    assert.equal(psql(`select amount_cents||'/'||platform_fee_cents||'/'||lease_id from payments where tenant_id='${T.sam}'`),
      "120000/6000/00000000-0000-0000-0000-000000000c02", "full amount, 5% fee, lease-scoped");
    const create = out.stripe.find((c) => c.path === "/v1/payment_intents");
    assert.equal(create.body.amount, "120000"); assert.equal(create.body.application_fee_amount, "6000");
    assert.equal(create.body["transfer_data[destination]"], "acct_test_fixture");
  });
  test("paying again after the first is processing is refused (nothing more payable)", async () => {
    const out = await pay([req("sam", 120000)]);
    assert.equal(out.results[0].status, 409);
    assert.equal(rows([T.sam]), 1);
  });
});

describe("co-tenants on one lease cannot exceed the lease obligation", () => {
  test("stale-balance race: both read $1,500 payable, both submit $1,000 → at most $1,500 accepted", async () => {
    // Noah's request reads the balance, then is held at the bank-account check while Maya's completes end to end.
    const out = await pay([req("maya", 100000), req("noah", 100000)], { pm_noah: 2500 });
    const accepted = pending([T.maya, T.noah]);
    assert.ok(accepted <= 150000, `lease obligation exceeded: ${accepted / 100} pending against $1,500 (${JSON.stringify(out.results.map((r) => r.status))})`);
    assert.equal(out.results.filter((r) => r.status === 200).length, 1);
  });
  test("three co-tenants submit the full $1,800 at the same moment → exactly one is accepted", async () => {
    const out = await pay([req("ava", 180000), req("ben", 180000), req("cal", 180000)]);
    assert.equal(out.results.filter((r) => r.status === 200).length, 1, JSON.stringify(out.results));
    assert.equal(pending([T.ava, T.ben, T.cal]), 180000);
    assert.equal(out.stripe.filter((c) => c.path === "/v1/payment_intents").length, 1, "one PaymentIntent created");
  });
});

describe("partial payments (single tenant, $1,000)", () => {
  test("$400 then $700 (over remaining) then $600 from a second bank account", async () => {
    assert.equal((await pay([req("fay", 40000)])).results[0].status, 200);
    assert.equal((await pay([req("fay", 70000, "pm_fay2")])).results[0].status, 409, "over the remaining $600");
    const third = await pay([req("fay", 60000, "pm_fay2")]);
    assert.equal(third.results[0].status, 200, "remaining balance from a second account");
    assert.equal(pending([T.fay]), 100000);
    assert.equal(psql(`select string_agg(platform_fee_cents::text, ',' order by amount_cents) from payments where tenant_id='${T.fay}'`), "2000,3000");
    // Recorded behaviour: two ACH payments for one obligation are processing at once (no one-at-a-time rule server-side).
    assert.equal(Number(psql(`select count(*) from payments where tenant_id='${T.fay}' and status='pending'`)), 2);
  });
});
