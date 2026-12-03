// tests/autopay-shared-lease.test.mjs
// Regression: autopay-collect charged every autopay tenant independently. On a shared lease both
// co-tenants would each be debited the full rent (its payment rows had no lease_id, so the lease-level
// pending check never saw the first debit). Autopay now skips shared leases and lease-lookup failures,
// before any Stripe call. (Autopay can't be enabled from the app today; this is a fail-safe.)
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
process.env.VERCEL_ENV = "production";
process.env.CRON_SECRET = "cron-test-secret";

const { supabaseAdmin } = await import("../api/_lib/auth.js");
const { default: handler } = await import("../api/cron.js");

const LEASE = "00000000-0000-0000-0000-0000000002a0";
const tenants = [
  { id: "t-alisia", name: "Alisia", tenant_payment_methods: [{ stripe_customer_id: "cus_a", stripe_payment_method_id: "pm_a" }] },
  { id: "t-jaida",  name: "Jaida",  tenant_payment_methods: [{ stripe_customer_id: "cus_j", stripe_payment_method_id: "pm_j" }] },
];
let rpcCalls = [];
function setup({ leaseErr = null } = {}) {
  rpcCalls = [];
  supabaseAdmin.rpc = async (name, args) => { rpcCalls.push([name, args]); return { data: name === "a2_generate_charges" ? [] : { ledger_active: true, online_available: true, payable_cents: 150000 }, error: null }; };
  supabaseAdmin.from = (table) => {
    const st = { table, filters: {}, head: false };
    const b = {
      select(_c, opts) { if (opts?.head) st.head = true; return b; },
      eq(k, v) { st.filters[k] = v; return b; },
      maybeSingle() { return Promise.resolve({ data: null, error: null }); },
      upsert() { return Promise.resolve({ error: null }); },
      then(res, rej) {
        let out;
        if (table === "tenants") out = { data: tenants, error: null };
        else if (table === "lease_tenants" && st.head) out = { count: 2, error: null };
        else if (table === "lease_tenants") out = leaseErr ? { data: null, error: leaseErr } : { data: [{ lease_id: LEASE }], error: null };
        else out = { data: [], error: null };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return b;
  };
}
function call() {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ code: this.statusCode, body: b }); return this; }, end() { resolve({ code: this.statusCode }); } };
    handler({ method: "GET", query: { job: "autopay-collect", force: "true" }, headers: { authorization: "Bearer cron-test-secret" } }, res);
  });
}

test("co-tenants on a shared lease are never auto-debited", async () => {
  setup();
  const r = await call();
  assert.equal(r.code, 200);
  assert.equal(r.body.charged, 0);
  assert.equal(r.body.errors, 0, "no Stripe call was attempted");
  assert.equal(r.body.skipped, 2);
  assert.ok(r.body.details.every(d => d.reason === "shared lease: autopay not supported"), JSON.stringify(r.body.details));
  assert.ok(!rpcCalls.some(([n]) => n === "a2_pay_rent_internal"));
});

test("lease lookup failure → skipped, not charged", async () => {
  setup({ leaseErr: { message: "boom" } });
  const r = await call();
  assert.equal(r.body.charged, 0);
  assert.equal(r.body.errors, 0);
  assert.ok(r.body.details.every(d => d.reason === "lease lookup failed"));
});
