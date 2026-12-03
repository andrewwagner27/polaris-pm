// tests/ai-payment-context.test.mjs
// The AI's "verified payment records" must cover the whole lease (one obligation): when Jaida pays the shared
// rent, Alisia asking "did rent go through?" must see that payment (labelled as the co-tenant's), not "unavailable".
import { test } from "node:test";
import assert from "node:assert/strict";
const { getPaymentContext } = await import("../api/_lib/tenantPaymentContext.js");

const ALISIA = "00000000-0000-0000-0000-0000000001a1", JAIDA = "00000000-0000-0000-0000-0000000001a2";
const LEASE = "00000000-0000-0000-0000-0000000002a0";

function fakeDb({ links = [{ lease_id: LEASE }], linkErr = null, payments = [], payErr = null } = {}) {
  const seen = {};
  const db = { from(table) {
    const b = { _t: table, select() { return b; }, eq(k, v) { seen[table + ".eq"] = `${k}=${v}`; return b; },
      or(f) { seen[table + ".or"] = f; return b; }, order() { return b; },
      limit() { return Promise.resolve(table === "payments" ? { data: payments, error: payErr } : { data: links, error: linkErr }); },
      then(res, rej) { return Promise.resolve(table === "lease_tenants" ? { data: links, error: linkErr } : { data: payments, error: payErr }).then(res, rej); } };
    return b;
  } };
  return { db, seen };
}

test("co-tenant's pending payment on the shared lease is visible, labelled as the co-tenant's", async () => {
  const { db, seen } = fakeDb({ payments: [{ tenant_id: JAIDA, status: "pending", amount_cents: 150000, created_at: "2026-12-02T15:00:00Z" }] });
  const c = await getPaymentContext(db, ALISIA, "did my rent payment go through?");
  assert.equal(seen["payments.or"], `tenant_id.eq.${ALISIA},lease_id.in.(${LEASE})`);
  assert.match(c, /"status":"processing"/);
  assert.match(c, /"paid_by":"co-tenant on the same lease"/);
  assert.match(c, /150000/);
});

test("lease lookup failure → unavailable, never a partial history", async () => {
  const { db } = fakeDb({ linkErr: { message: "boom" } });
  assert.equal(await getPaymentContext(db, ALISIA, "rent paid?"), "Verified recent payment records: unavailable.");
});

test("tenant with no lease → own payments only", async () => {
  const { db, seen } = fakeDb({ links: [], payments: [{ tenant_id: ALISIA, status: "paid", amount_cents: 90000, created_at: "x", paid_at: "y" }] });
  const c = await getPaymentContext(db, ALISIA, "was my payment received");
  assert.equal(seen["payments.or"], undefined);
  assert.equal(seen["payments.eq"], `tenant_id=${ALISIA}`);
  assert.match(c, /"paid_by":"this tenant"/);
});

test("non-payment question → no lookup", async () => {
  const { db, seen } = fakeDb();
  assert.equal(await getPaymentContext(db, ALISIA, "my sink is leaking"), "");
  assert.deepEqual(seen, {});
});
