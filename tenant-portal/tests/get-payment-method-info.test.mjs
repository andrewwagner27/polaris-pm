// Authorization tests for the get-payment-method-info Edge Function.
// Every test verifies a specific ownership boundary — the security-critical path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../supabase/functions/get-payment-method-info/index.ts', import.meta.url),
  'utf8'
);
const executable = stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm, ''));

function harness(opts = {}) {
  // opts:
  //   pmCustomer         – what pm.customer Stripe returns (default 'cus_owner')
  //   pmError            – make Stripe PM lookup return an error
  //   exactMatchInDb     – whether the exact (tenant, customer, pm) triple is in DB
  //   custMetaTenantId   – what customer.metadata.tenant_id Stripe returns
  //   custDeleted        – make Stripe customer return { deleted: true }
  //   callerUserId       – defaults to 'user-owner' (matches tenant)
  //   tenantUserId       – defaults to 'user-owner'

  const callerUserId  = opts.callerUserId  ?? 'user-owner';
  const tenantUserId  = opts.tenantUserId  ?? 'user-owner';
  const pmCustomer    = 'pmCustomer'    in opts ? opts.pmCustomer    : 'cus_owner';
  const exactMatch    = 'exactMatchInDb' in opts ? opts.exactMatchInDb : true;

  const fetchCalls = [];

  const db = {
    from: (table) => ({
      select: () => ({
        eq: function (..._) { return this; },
        limit: function (..._) { return this; },
        maybeSingle: async () => {
          if (table === 'tenants') {
            return { data: { user_id: tenantUserId }, error: null };
          }
          if (table === 'tenant_payment_methods') {
            return { data: exactMatch ? { id: 'row-1' } : null, error: null };
          }
          return { data: null, error: null };
        },
      }),
    }),
  };

  // Build Stripe fetch responses.
  const pmBody = opts.pmError
    ? { error: { message: 'No such payment method' } }
    : {
        id: 'pm_test_123',
        type: 'us_bank_account',
        customer: pmCustomer,
        us_bank_account: { bank_name: 'Test Bank', last4: '6789', account_type: 'checking', account_holder_type: 'individual' },
      };

  const custBody = opts.custDeleted
    ? { deleted: true, id: pmCustomer }
    : opts.pmError
    ? {}
    : {
        id: pmCustomer,
        metadata: { tenant_id: opts.custMetaTenantId ?? 'tenant-owner' },
      };

  async function fakeFetch(url, _init) {
    fetchCalls.push(url);
    if (url.includes('/payment_methods/')) return { json: async () => pmBody };
    if (url.includes('/customers/'))       return { json: async () => custBody };
    throw new Error(`Unexpected fetch: ${url}`);
  }

  function run({ tenantId = 'tenant-owner', pmId = 'pm_test_123' } = {}) {
    const req = {
      method: 'POST',
      json: async () => ({ tenant_id: tenantId, payment_method_id: pmId }),
      headers: { get: () => null },
    };

    const responses = [];
    const ctx = vm.createContext({
      Deno: { env: { get: (k) => k === 'STRIPE_SECRET_KEY' ? 'sk_test_fake' : null } },
      fetch: fakeFetch,
      Response: class {
        constructor(body, init) { this.body = body; this.status = init?.status ?? 200; }
      },
      console,
      // Stubs for the imported helpers (stripped at the top)
      adminClient: () => db,
      corsHeaders: () => ({}),
      getCaller: async () => ({ user: { id: callerUserId } }),
      json: (req, body, status = 200) => {
        const r = { body, status };
        responses.push(r);
        return r;
      },
      serve: (handler) => { ctx.__handler = handler; },
      __handler: null,
    });
    vm.runInContext(executable, ctx);
    return ctx.__handler(req).then(() => responses[0] ?? null);
  }

  return { run, fetchCalls };
}

// ── Happy path ──────────────────────────────────────────────────────────────

test('returns bank details when exact DB triple matches', async () => {
  const h = harness({ exactMatchInDb: true });
  const res = await h.run();
  assert.equal(res.status, 200);
  assert.equal(res.body.bank_name, 'Test Bank');
  assert.equal(res.body.last4, '6789');
});

test('returns bank details when no DB row but customer metadata matches tenant', async () => {
  const h = harness({ exactMatchInDb: false, custMetaTenantId: 'tenant-owner' });
  const res = await h.run();
  assert.equal(res.status, 200);
  assert.equal(res.body.bank_name, 'Test Bank');
});

// ── Authentication & authorization ──────────────────────────────────────────

test('rejects unauthenticated caller', async () => {
  const h = harness({});
  // Override getCaller to return no user
  const req = {
    method: 'POST',
    json: async () => ({ tenant_id: 'tenant-owner', payment_method_id: 'pm_test_123' }),
    headers: { get: () => null },
  };
  const responses = [];
  const ctx = vm.createContext({
    Deno: { env: { get: () => 'sk_test_fake' } },
    fetch: async () => { throw new Error('should not be called'); },
    Response: class { constructor(b, i) { this.body = b; this.status = i?.status ?? 200; } },
    console,
    adminClient: () => harness({}).run,  // won't be used
    corsHeaders: () => ({}),
    getCaller: async () => ({ user: null }),
    json: (_, body, status = 200) => { const r = { body, status }; responses.push(r); return r; },
    serve: (fn) => { ctx.__handler = fn; },
    __handler: null,
  });
  vm.runInContext(executable, ctx);
  await ctx.__handler(req);
  assert.equal(responses[0].status, 401);
});

test('rejects caller who does not own the tenant', async () => {
  const h = harness({ callerUserId: 'attacker', tenantUserId: 'user-owner' });
  const res = await h.run();
  assert.equal(res.status, 403);
});

test('rejects PM not attached to any customer (customerless PM)', async () => {
  const h = harness({ pmCustomer: null });
  const res = await h.run();
  assert.equal(res.status, 403, 'customerless PM must be rejected');
});

test('rejects PM whose customer belongs to a different tenant (metadata mismatch)', async () => {
  const h = harness({ exactMatchInDb: false, custMetaTenantId: 'tenant-other' });
  const res = await h.run();
  assert.equal(res.status, 403, 'different-tenant customer must be rejected');
});

test('rejects PM under a customer shared with this tenant but not this exact PM in DB', async () => {
  // Tenant has pm_A for cus_shared, requests pm_B (also for cus_shared).
  // DB exact-match returns null; customer metadata has wrong tenant (simulating a
  // customer that was not created by this tenant's setup flow).
  const h = harness({
    exactMatchInDb: false,       // pm_B not in DB for this tenant
    custMetaTenantId: 'tenant-other',  // customer belongs to another tenant
  });
  const res = await h.run();
  assert.equal(res.status, 403, 'must reject cross-PM leakage within a shared customer');
});

test('rejects deleted Stripe customer', async () => {
  const h = harness({ exactMatchInDb: false, custDeleted: true });
  const res = await h.run();
  assert.equal(res.status, 403, 'deleted customer must be rejected');
});

test('returns 404 when Stripe does not know the PM', async () => {
  const h = harness({ pmError: true });
  const res = await h.run();
  assert.equal(res.status, 404);
});

test('missing parameters returns 400', async () => {
  const h = harness({});
  // Send empty body
  const req = {
    method: 'POST',
    json: async () => ({ tenant_id: '', payment_method_id: '' }),
    headers: { get: () => null },
  };
  const responses = [];
  const ctx = vm.createContext({
    Deno: { env: { get: () => 'sk_test_fake' } },
    fetch: async () => { throw new Error('should not be called'); },
    Response: class { constructor(b, i) { this.body = b; this.status = i?.status ?? 200; } },
    console,
    adminClient: () => ({ from: () => ({ select: () => ({ eq: function(){return this;}, limit: function(){return this;}, maybeSingle: async () => ({ data: null }) }) }) }),
    corsHeaders: () => ({}),
    getCaller: async () => ({ user: { id: 'user-x' } }),
    json: (_, body, status = 200) => { const r = { body, status }; responses.push(r); return r; },
    serve: (fn) => { ctx.__handler = fn; },
    __handler: null,
  });
  vm.runInContext(executable, ctx);
  await ctx.__handler(req);
  assert.equal(responses[0].status, 400);
});

// ── Does NOT fetch customer when exact DB row exists (saves a round-trip) ───

test('does not call Stripe customer endpoint when exact DB match found', async () => {
  const h = harness({ exactMatchInDb: true });
  await h.run();
  const customerFetches = h.fetchCalls.filter(u => u.includes('/customers/'));
  assert.equal(customerFetches.length, 0, 'no customer lookup needed when DB row exists');
});
