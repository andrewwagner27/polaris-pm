// Execute the actual Deno endpoint in an isolated VM. All Stripe/DB/auth I/O is fake.
// These are handler integration tests, not evidence of a Stripe sandbox settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { stripePublishableKey } from '../src/lib/stripeConfig.js';
import { settleSubmission, slotAmount, unconfirmedNotice } from '../supabase/functions/_shared/payment-reconcile.js';
import { stripeGetter } from '../supabase/functions/_shared/stripe-events.js';
import { classifyRefusal, problemNotice, tenantWords } from '../supabase/functions/_shared/payment-problems.js';

const source = readFileSync(new URL('../supabase/functions/create-payment-intent/index.ts', import.meta.url), 'utf8');
const executable = stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm, ''));
function harness(options = {}) {
  const requests = [], records = [], tokenUpdates = [];
  const tenant = { user_id: 'user-test', unit_id: 'unit-test' };
  const rows = {
    tenants: options.foreignTenant ? { ...tenant, user_id: 'other-user' } : tenant,
    // unregisteredMethod simulates a removed/inactive/unowned payment method (no active DB record).
    tenant_payment_methods: options.unregisteredMethod ? null : { id: 'saved-test' },
    units: { property_id: 'property-test' }, properties: { owner_email: 'owner@example.invalid' },
    payment_idempotency_tokens: { created_at: new Date(Date.now() - (options.slotAgeHours || 0) * 3600e3).toISOString() },
    landlords: options.noOwner ? null : { stripe_account_id: 'acct_test_owner', stripe_onboarded: true },
  };
  const FIXTURE_TOKEN = 'payrent:fixture-00000000-0000-0000-0000-000000000001';
  const db = {
    rpc: async (fn, params) => {
      if (fn === 'a2_pay_rent_internal') {
        const payable = options.payableCentsOverride ?? 150000;
        return { data: { ledger_active: true, payable_cents: payable, open_rent_cents: 150000, pending_cents: 150000 - payable, ...(options.otherCents ? { other_payable_cents: options.otherCents, total_payable_cents: payable + options.otherCents } : {}) }, error: options.ledgerError ? { message: 'unavailable' } : null };
      }
      if (fn === 'lease_current_for_tenant') {
        // STAGED_20261208 lookup of the applicable lease. leaseFn: 'missing' = database before the migration.
        if (options.leaseFn === 'missing') return { data: null, error: { code: 'PGRST202', message: 'not found' } };
        if (options.leaseFn === 'error') return { data: null, error: { code: '57014', message: 'timeout' } };
        return { data: options.currentLease ?? null, error: null };
      }
      if (fn === 'acquire_payment_token') {
        if (options.tokenError) return { data: null, error: { message: 'DB error' } };
        const context = params.p_context;
        if (options.conflictingToken) {
          return { data: [{ token: FIXTURE_TOKEN, context: 'different:context:value', is_new: false }], error: null };
        }
        return { data: [{ token: FIXTURE_TOKEN, context, is_new: !options.slotAgeHours }], error: null };
      }
      return { data: null, error: { message: `Unexpected RPC: ${fn}` } };
    },
    from(table) {
      const q = {
        select() { return q; }, eq() { return q; }, limit() { return q; },
        maybeSingle: async () => ({ data: rows[table], error: null }),
        update(fields) {
          if (table === 'payment_idempotency_tokens') tokenUpdates.push(fields);
          return q;
        },
        upsert: async (items) => { records.push(...items); return { error: options.recordError ? { message: 'unavailable' } : null }; },
      };
      return q;
    },
  };
  let handler;
  const quiet = { error() {} };
  vm.runInNewContext(executable, {
    settleSubmission: (slot, deps) => settleSubmission(slot, { ...deps, log: quiet }), slotAmount, unconfirmedNotice, classifyRefusal, problemNotice, tenantWords,
    stripeGetter: (key) => stripeGetter(key, (url, init) => fakeFetch(url, init)),
    serve: fn => { handler = fn; }, adminClient: () => db,
    getCaller: async () => options.unauthenticated ? null : { user: { id: 'user-test' } },
    corsHeaders: () => ({}), json: (_req, body, status = 200) => Response.json(body, { status }),
    Response, URLSearchParams, console: { error() {} }, setTimeout: (fn) => { fn(); },
    Deno: { env: { get: () => 'test-key-not-real' } },
    fetch: (url, init) => fakeFetch(url, init),
  });
  async function fakeFetch(url, init = {}) {
      requests.push({ url, ...init });
      const path = new URL(url).pathname;
      // Note: /v1/customers is no longer fetched — auth uses the DB record unconditionally.
      if (path === '/v1/payment_methods/pm_test') return Response.json({ type: options.card ? 'card' : 'us_bank_account', customer: options.foreignMethod ? 'cus_other' : 'cus_test', us_bank_account: options.removedMethod ? null : { last4: '6789', bank_name: 'Test Bank' } });
      if (path === '/v1/accounts/acct_test_owner') return Response.json({ id: 'acct_test_owner', details_submitted: true, charges_enabled: !options.unreadyOwner, payouts_enabled: true, capabilities: { transfers: 'active' } }, { status: options.missingOwner ? 404 : 200 });
      if (path === '/v1/payment_intents/pi_sandbox_fixture/cancel') return Response.json({ id: 'pi_sandbox_fixture', status: 'canceled' });
      if (path === '/v1/payment_intents') {
        if (options.networkError) throw new Error('unreachable');
        const tries = requests.filter(x => x.method === 'POST').length;
        if (tries <= (options.lostAnswers || 0)) throw new Error('connection reset');
        if (tries <= (options.serverErrors || 0)) return Response.json({ error: { message: 'try again' } }, { status: 500 });
        if (options.keyMismatch) return Response.json({ error: { type: 'idempotency_error', message: 'Keys must match' } }, { status: 400 });
        if (tries <= (options.stillRunning || 0)) return Response.json({ error: { type: 'invalid_request_error', code: options.busyCode || 'idempotency_key_in_use', message: 'in progress' } }, { status: options.busyStatus || 400 });
        if (options.stripeError) return Response.json({ error: { message: 'Bank debit was declined' } }, { status: 402 });
        return Response.json({ id: 'pi_sandbox_fixture', status: options.status || 'processing' });
      }
      throw new Error(`Unexpected network access: ${url}`);
  }
  const run = async (body = {}, method = 'POST') => {
    const req = new Request('https://fixture.invalid', { method, ...(method === 'POST' ? { body: JSON.stringify({ tenant_id: 'tenant-test', customer_id: 'cus_test', payment_method_id: 'pm_test', purpose: 'rent', amount_cents: 150000, ...body }) } : {}) });
    const response = await handler(req);
    return { status: response.status, body: await response.json() };
  };
  return { run, requests, records, tokenUpdates };
}

test('$1,500 ACH processing: actual endpoint requests $75 fee and connected destination; records pending, never paid', async () => {
  const h = harness(); const r = await h.run();
  assert.equal(r.status, 200); assert.equal(r.body.status, 'processing');
  const create = h.requests.find(x => x.method === 'POST');
  assert.equal(create.url, 'https://api.stripe.com/v1/payment_intents');
  const p = create.body;
  assert.equal(p.get('amount'), '150000'); assert.equal(p.get('application_fee_amount'), '7500');
  assert.equal(Number(p.get('amount')) - Number(p.get('application_fee_amount')), 142500);
  assert.equal(p.get('transfer_data[destination]'), 'acct_test_owner');
  assert.equal(p.get('payment_method_types[]'), 'us_bank_account');
  assert.equal([...p.keys()].some(k => k.includes('mandate_data')), false);
  assert.equal(h.records.length, 1); assert.equal(h.records[0].status, 'pending');
  assert.equal(h.records[0].amount_cents, 150000); assert.equal(h.records[0].platform_fee_cents, 7500);
  assert.equal(h.records[0].origin, 'tenant_pay_rent');
  // Token committed after DB record succeeds
  assert.ok(h.tokenUpdates.some(u => u.status === 'committed'));
});

for (const [name, options, body, expected] of [
  ['no session', { unauthenticated: true }, {}, 401],
  ['wrong tenant', { foreignTenant: true }, {}, 403],
  ['unregistered or inactive payment method', { unregisteredMethod: true }, {}, 403],
  ['wrong bank owner', { foreignMethod: true }, {}, 403],
  ['card instead of ACH', { card: true }, {}, 403],
  ['overpayment (amount > balance)', {}, { amount_cents: 999999 }, 409],
  ['ledger failure', { ledgerError: true }, {}, 409],
  ['token acquisition failure', { tokenError: true }, {}, 409],
  ['owner not mapped', { noOwner: true }, {}, 409],
  ['owner no longer ready', { unreadyOwner: true }, {}, 409],
  ['owner from different Stripe account or mode', { missingOwner: true }, {}, 409],
  ['applicable-lease lookup failure', { leaseFn: 'error' }, {}, 503],
]) test(`${name}: no charge and no payment row`, async () => {
  const h = harness(options); const r = await h.run(body);
  assert.equal(r.status, expected); assert.equal(h.requests.some(x => x.method === 'POST'), false);
  assert.equal(h.records.length, 0);
});

test('database before STAGED_20261208 (no lease function): falls back to the membership lookup and still charges once', async () => {
  const h = harness({ leaseFn: 'missing' }); const r = await h.run();
  assert.equal(r.status, 200); assert.equal(h.records.length, 1);
});

test('conflicting in-flight payment: existing pending token with different context returns 409 without calling Stripe', async () => {
  const h = harness({ conflictingToken: true }); const r = await h.run();
  assert.equal(r.status, 409);
  assert.match(r.body.error, /already being processed/);
  assert.equal(h.requests.some(x => x.method === 'POST'), false);
  assert.equal(h.records.length, 0);
});

for (const options of [{ stripeError: true }, { status: 'requires_action' }, { status: 'requires_payment_method' }, { status: 'canceled' }]) {
  test(`Stripe ${JSON.stringify(options)} never produces submitted success or pending row`, async () => {
    const h = harness(options); const r = await h.run();
    assert.ok(r.status >= 400); assert.ok(r.body.error); assert.equal(h.records.length, 0);
    // Token marked failed so the user can retry
    assert.ok(h.tokenUpdates.some(u => u.status === 'failed'));
  });
}
// Stripe may have taken the charge although its answer never arrived. Releasing the slot then would let a second
// attempt create a second charge.
for (const options of [{ lostAnswers: 1 }, { lostAnswers: 2 }, { serverErrors: 2 }]) {
  test(`no clear answer from Stripe ${JSON.stringify(options)}: asks again with the same key and records one payment`, async () => {
    const h = harness(options); const r = await h.run();
    assert.equal(r.status, 200); assert.equal(h.records.length, 1);
    const keys = h.requests.filter(x => x.method === 'POST').map(x => x.headers['Idempotency-Key']);
    assert.ok(keys.length > 1); assert.equal(new Set(keys).size, 1);
    assert.equal(h.tokenUpdates.some(u => u.status === 'failed'), false);
  });
}
test('another copy of the same request still running at Stripe is not a refusal: ask again, one payment', async () => {
  const h = harness({ stillRunning: 2 }); const r = await h.run();
  assert.equal(r.status, 200); assert.equal(h.records.length, 1); assert.ok(!h.tokenUpdates.some((u) => u.status === 'failed'));
});
for (const options of [{ networkError: true }, { serverErrors: 9 }, { keyMismatch: true }, { stillRunning: 9 }, { stillRunning: 9, busyCode: 'lock_timeout', busyStatus: 429 }]) {
  test(`Stripe outcome still unknown ${JSON.stringify(options)}: the payment slot is kept, so a retry cannot charge twice`, async () => {
    const h = harness(options); const r = await h.run();
    assert.equal(r.status, 503); assert.match(r.body.error, /won't be charged twice/); assert.equal(h.records.length, 0);
    assert.equal(h.requests.filter(x => x.method === 'POST').length, 3); assert.equal(h.tokenUpdates.length, 0);
  });
}
test('a kept slot is replayed while Stripe still remembers the key, and refused after that', async () => {
  const soon = harness({ slotAgeHours: 1 }); assert.equal((await soon.run()).status, 200);
  const late = harness({ slotAgeHours: 24 }); const r = await late.run();
  assert.equal(r.status, 409); assert.match(r.body.error, /Do not pay again/);
  assert.equal(late.requests.some(x => x.method === 'POST'), false); assert.equal(late.tokenUpdates.length, 0);
});
test('submitted payment with database failure warns against paying again and includes reconciliation reference', async () => {
  const h = harness({ recordError: true }); const r = await h.run();
  assert.equal(r.status, 503); assert.match(r.body.error, /Do not pay again/);
  assert.equal(r.body.payment_intent_id, 'pi_sandbox_fixture');
  // Token stays pending (not released) so the user cannot double-pay on retry
  assert.equal(h.tokenUpdates.filter(u => u.status === 'committed' || u.status === 'failed').length, 0);
});
test('same observed ledger state sends same Stripe idempotency key across retries', async () => {
  const h = harness(); await h.run(); await h.run();
  const keys = h.requests.filter(x => x.method === 'POST').map(x => x.headers['Idempotency-Key']);
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
  // Key comes from a durable DB token, not a time bucket — safe across any timing boundary.
});
test('GET is rejected before Stripe or database access', async () => {
  const h = harness(); assert.equal((await h.run({}, 'GET')).status, 405); assert.equal(h.requests.length, 0);
});

// Partial payment: tenants may pay any positive amount up to the full balance.
// The ledger tracks pending_cents so co-tenants automatically see the reduced payable amount.
test('partial payment (amount < balance): accepted and recorded', async () => {
  const h = harness(); const r = await h.run({ amount_cents: 75000 }); // $750 of $1,500 owed
  assert.equal(r.status, 200, 'partial payment is accepted');
  assert.equal(h.requests.some(x => x.method === 'POST'), true, 'Stripe charge created for partial amount');
  assert.equal(h.records.length, 1, 'payment row created for partial amount');
  assert.equal(h.records[0].amount_cents, 75000, 'recorded amount matches partial request');
});
test('overpayment (amount > balance): rejected before Stripe', async () => {
  const h = harness(); const r = await h.run({ amount_cents: 999999 }); // $9999.99 against $1,500 owed
  assert.equal(r.status, 409, 'overpayment is rejected');
  assert.equal(h.requests.some(x => x.method === 'POST'), false, 'no Stripe charge for overpayment');
  assert.equal(h.records.length, 0, 'no payment row for overpayment');
});

// Input strictness: fractional cents, removed payment methods, unverified DB records.
test('fractional cents rejected before Stripe', async () => {
  const h = harness(); const r = await h.run({ amount_cents: 1234.5 });
  assert.equal(r.status, 400, 'fractional amount_cents is rejected');
  assert.equal(h.requests.some(x => x.method === 'POST'), false, 'no Stripe charge for fractional amount');
  assert.equal(h.records.length, 0, 'no payment row for fractional amount');
});
test('removed payment method (null us_bank_account) rejected before Stripe', async () => {
  const h = harness({ removedMethod: true }); const r = await h.run();
  assert.equal(r.status, 403, 'removed payment method is rejected');
  assert.equal(h.requests.some(x => x.method === 'POST'), false, 'no Stripe charge for removed method');
  assert.equal(h.records.length, 0, 'no payment row for removed method');
});
test('no active DB record: payment method blocked even when Stripe method is valid', async () => {
  // The DB check is unconditional — customer metadata cannot bypass it.
  // unregisteredMethod=true returns null from tenant_payment_methods, simulating a
  // removed, deactivated, or never-registered payment method.
  const h = harness({ unregisteredMethod: true }); const r = await h.run();
  assert.equal(r.status, 403, 'missing DB record is rejected unconditionally');
  assert.equal(h.requests.some(x => x.method === 'POST'), false, 'no Stripe charge for unregistered method');
  assert.equal(h.records.length, 0, 'no payment row for unregistered method');
});

// Co-tenant payment exclusivity: once one lease member's payment is pending,
// the lease's payable_cents drops to 0, blocking the other co-tenant.
// The real guard is in a2_pay_rent_internal (lease-scoped pending check) backed
// by a unique partial index on payment_idempotency_tokens (lease_id, status=pending).
// This test simulates the shared-lease state by configuring the second harness to
// report payable_cents=0 (as the real RPC does once a pending payment exists).
test('co-tenant payment: second co-tenant blocked while first payment is pending', async () => {
  // Jaida submits first — succeeds.
  const h1 = harness(); const r1 = await h1.run({ tenant_id: 'tenant-jaida' });
  assert.equal(r1.status, 200); assert.equal(h1.records.length, 1);
  // Alisia attempts while Jaida's is pending: ledger returns payable_cents=0.
  // The real a2_pay_rent_internal scans by lease_id and subtracts pending amounts.
  const h2 = harness({ ledgerError: false, payableCentsOverride: 0 });
  const r2 = await h2.run({ tenant_id: 'tenant-alisia', amount_cents: 150000 });
  assert.equal(r2.status, 409, 'second co-tenant is blocked when first payment is pending');
  assert.equal(h2.records.length, 0, 'no payment row created for blocked co-tenant');
  assert.equal(h2.requests.some(x => x.method === 'POST'), false, 'no Stripe charge attempted');
});
test('frontend accepts only publishable keys, blocks live keys outside production and fails closed when missing', () => {
  assert.equal(stripePublishableKey('pk_test_fixture', 'preview'), 'pk_test_fixture');
  assert.equal(stripePublishableKey('pk_live_fixture', 'production'), 'pk_live_fixture');
  for (const env of ['preview', 'development', 'unknown', undefined]) assert.equal(stripePublishableKey('pk_live_fixture', env), null);
  for (const key of ['', undefined, 'sk_live_fixture', 'rk_test_fixture', 'garbage']) assert.equal(stripePublishableKey(key, 'production'), null);
});

// Rent plus a late fee is one bank debit; the database splits it across the charges when the row is recorded.
test('rent and a $50 late fee: one charge for the total, one Rent payment row', async () => {
  const h = harness({ otherCents: 5000 }); const r = await h.run({ amount_cents: 155000 });
  assert.equal(r.status, 200);
  const charges = h.requests.filter(x => x.method === 'POST');
  assert.equal(charges.length, 1); assert.equal(charges[0].body.get('amount'), '155000');
  assert.equal(h.records.length, 1); assert.equal(h.records[0].amount_cents, 155000); assert.equal(h.records[0].category, 'Rent');
});
test('more than everything due is still refused; a fee alone can be paid', async () => {
  const over = harness({ otherCents: 5000 }); assert.equal((await over.run({ amount_cents: 155001 })).status, 409); assert.equal(over.records.length, 0);
  const feeOnly = harness({ payableCentsOverride: 0, otherCents: 5000 }); assert.equal((await feeOnly.run({ amount_cents: 5000 })).status, 200);
});
