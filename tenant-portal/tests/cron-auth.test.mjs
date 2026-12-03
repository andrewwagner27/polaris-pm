// tests/cron-auth.test.mjs
// Regression: late-rent-reminder and autopay-collect checked the cron secret only "if CRON_SECRET is set",
// so with it unset anyone could trigger tenant reminders (force=true) or the monthly ACH debit run.
// They now use hasCronSecret (fail-closed, timing-safe), like daily-recap. No network: the handler
// must return 401 before touching Supabase or Stripe.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
process.env.VERCEL_ENV = "production";
delete process.env.CRON_SECRET;

const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (...a) => { calls++; return realFetch(...a); };
const { default: handler } = await import("../api/cron.js");

function call(job, headers = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ code: this.statusCode, body: b }); return this; }, end() { resolve({ code: this.statusCode }); } };
    handler({ method: "GET", query: { job, force: "true" }, headers }, res);
  });
}

for (const job of ["late-rent-reminder", "autopay-collect"]) {
  test(`${job}: refused when CRON_SECRET is unset`, async () => {
    const r = await call(job, { authorization: "Bearer " });
    assert.equal(r.code, 401);
    assert.equal(calls, 0, "no outbound call before auth");
  });
  test(`${job}: refused with a wrong secret`, async () => {
    process.env.CRON_SECRET = "right-secret";
    const r = await call(job, { authorization: "Bearer wrong" });
    delete process.env.CRON_SECRET;
    assert.equal(r.code, 401);
    assert.equal(calls, 0);
  });
}
