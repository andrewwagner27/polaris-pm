// tests/db/payment-lifecycle.e2e.mjs — ACH lifecycle on a shared $1,500 lease through the REAL Edge Functions
// (create-payment-intent, stripe-webhook) under Deno, with events signed exactly as Stripe signs them.
// What each co-tenant and the landlord read comes from the same RPCs the app calls (a2_pay_rent_due,
// a2_tenant_ledger, a2_tenant_balances). Stripe's API is faked; the database, Auth and PostgREST are real.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { psql, T, LANDLORD, PASSWORD, AUTH, SERVICE, http, rest, onboard, login, runEdge } from "./e2e/helpers.mjs";

const WHSEC = "whsec_e2e_local_only";
const S = {};
const methods = { pm_maya: { customer: "cus_maya", last4: "1111" }, pm_noah: { customer: "cus_noah", last4: "2222" } };
const sign = (raw, secret = WHSEC, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
let seq = 0;
function event(type, pi, extra = {}) {
  return JSON.stringify({ id: `evt_e2e_${++seq}`, object: "event", type, created: Math.floor(Date.now() / 1000), livemode: false,
    data: { object: { id: pi, object: "payment_intent", status: type.endsWith("succeeded") ? "succeeded" : "requires_payment_method",
      latest_charge: `ch_${pi}`, metadata: { tenant_id: T.maya, purpose: "rent" }, ...extra } } });
}
const deliver = (raws, opts = {}) => runEdge("stripe-webhook", {
  env: { STRIPE_WEBHOOK_SECRET: WHSEC }, charges: opts.charges || {},
  requests: raws.map((raw) => ({ raw, headers: { "Stripe-Signature": opts.sig ? opts.sig(raw) : sign(raw) } })) });
const payRent = (who, amount) => runEdge("create-payment-intent", { methods, requests: [{ token: S[who].token,
  body: { tenant_id: T[who], amount_cents: amount, purpose: "rent", payment_method_id: `pm_${who}`, customer_id: `cus_${who}` } }] });

async function views() {   // what each person's screens read
  const due = async (who) => (await rest("/rpc/a2_pay_rent_due", { method: "POST", token: S[who].token, body: { p_tenant: T[who] } })).json;
  const bal = async (who) => { const l = (await rest("/rpc/a2_tenant_ledger", { method: "POST", token: S[who].token, body: { p_tenant: null } })).json; return l.at(-1)?.balance_cents; };
  const [m, n] = [await due("maya"), await due("noah")];
  const landlord = (await rest("/rpc/a2_tenant_balances", { method: "POST", token: S.landlord, body: { p_as_of: null, p_scope: "portfolio", p_scope_id: null } })).json;
  const unit1 = (Array.isArray(landlord) ? landlord : []).filter((r) => [T.maya, T.noah].includes(r.tenant_id));
  const collected = Number(psql(`select coalesce(sum(amount_cents),0) from payments where lease_id='00000000-0000-0000-0000-000000000c01' and status='paid'`));
  return { payable: [m.payable_cents, n.payable_cents], pending: [m.pending_cents, n.pending_cents], ledger: [await bal("maya"), await bal("noah")], collected, landlordRows: unit1 };
}

before(async () => {
  psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
  await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
  psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
  S.landlord = await login(LANDLORD.email);
  S.maya = await onboard(T.maya, "maya@test.invalid", "Maya Shared");
  S.noah = await onboard(T.noah, "noah@test.invalid", "Noah Shared");
  for (const w of ["maya", "noah"]) psql(`insert into tenant_payment_methods (tenant_id, stripe_customer_id, stripe_payment_method_id, bank_name, last4)
    values ('${T[w]}', 'cus_${w}', 'pm_${w}', 'TEST BANK', '${methods[`pm_${w}`].last4}')`);
});

describe("$1,500 shared lease: failure, then success", () => {
  test("before payment: payable $1,500 for both, nothing processing or collected", async () => {
    const v = await views();
    assert.deepEqual(v.payable, [150000, 150000]); assert.deepEqual(v.pending, [0, 0]); assert.equal(v.collected, 0);
  });

  test("while processing: payable $0 and processing $1,500 for BOTH co-tenants", async () => {
    const r = await payRent("maya", 150000);
    assert.equal(r.results[0].status, 200, JSON.stringify(r.results[0].body));
    S.pi1 = r.results[0].body.payment_intent_id;
    const v = await views();
    assert.deepEqual(v.payable, [0, 0]); assert.deepEqual(v.pending, [150000, 150000]); assert.equal(v.collected, 0);
    assert.deepEqual(v.ledger, [150000, 150000], "posted balance does not drop until settlement");
  });

  test("a bad signature, a stale timestamp and a wrong secret are rejected and change nothing", async () => {
    const raw = event("payment_intent.payment_failed", S.pi1);
    const out = await deliver([raw, raw, raw], { sig: (r) => r }, );
    assert.ok(out.results.every((x) => x.status === 400));
    const stale = await deliver([raw], { sig: (r) => sign(r, WHSEC, Math.floor(Date.now() / 1000) - 3600) });
    const wrong = await deliver([raw], { sig: (r) => sign(r, "whsec_someone_else") });
    assert.equal(stale.results[0].status, 400); assert.equal(wrong.results[0].status, 400);
    assert.equal(psql(`select status from payments where stripe_payment_intent_id='${S.pi1}'`), "pending");
  });

  test("ACH failure: back to payable $1,500 for both; duplicate delivery is harmless", async () => {
    const raw = event("payment_intent.payment_failed", S.pi1);
    const out = await deliver([raw, raw]);
    assert.deepEqual(out.results.map((x) => x.status), [200, 200]);
    assert.equal(psql(`select status from payments where stripe_payment_intent_id='${S.pi1}'`), "failed");
    const v = await views();
    assert.deepEqual(v.payable, [150000, 150000]); assert.deepEqual(v.pending, [0, 0]); assert.equal(v.collected, 0);
  });

  test("the other co-tenant pays; success settles the lease for both; duplicates and a late failure change nothing", async () => {
    const r = await payRent("noah", 150000);
    assert.equal(r.results[0].status, 200, JSON.stringify(r.results[0].body));
    S.pi2 = r.results[0].body.payment_intent_id;
    const ok = event("payment_intent.succeeded", S.pi2);
    const out = await deliver([ok, ok, event("payment_intent.payment_failed", S.pi2)], { charges: { [`ch_${S.pi2}`]: 150000 } });
    assert.deepEqual(out.results.map((x) => x.status), [200, 200, 200]);
    const row = psql(`select status||'/'||stripe_application_fee_cents||'/'||stripe_transfer_destination from payments where stripe_payment_intent_id='${S.pi2}'`);
    assert.equal(row, "paid/7500/acct_test_fixture", "paid, 5% application fee, routed to the owner");
    const v = await views();
    assert.deepEqual(v.payable, [0, 0]); assert.deepEqual(v.pending, [0, 0]); assert.equal(v.collected, 150000);
    assert.deepEqual(v.ledger, [0, 0], "both co-tenants' balances are $0 (needs STAGED co-tenant ledger migration)");
    assert.equal(Number(psql(`select count(*) from payments where lease_id='00000000-0000-0000-0000-000000000c01' and status='paid'`)), 1, "one collected payment, not one per tenant");
  });

  test("an event for a Pay Rent payment Modus has not recorded yet is NOT acknowledged (Stripe retries)", async () => {
    const out = await deliver([event("payment_intent.succeeded", "pi_not_recorded_yet")]);
    assert.equal(out.results[0].status, 500);
  });

  test("a connected-account event signed with the platform secret is refused", async () => {
    const raw = JSON.stringify({ id: "evt_conn", type: "account.updated", account: "acct_test_fixture", created: Math.floor(Date.now() / 1000),
      data: { object: { id: "acct_test_fixture", details_submitted: true, charges_enabled: true, payouts_enabled: true } } });
    assert.equal((await deliver([raw])).results[0].status, 400);
  });
});
