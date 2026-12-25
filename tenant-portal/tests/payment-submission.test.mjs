// Release 1, payment integrity: one confirmed payment makes at most one bank debit (F-01, F-02, F-04, F-14, F-16).
// Pure rules and the settlement module with in-memory fakes. No network, no Stripe, no database.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openConfirmation, rememberSubmission, forgetSubmission, openSubmission, ask, readAnswer, findOutcome, newReference } from "../src/lib/paymentSubmission.js";
import { settleSubmission, unconfirmedNotice, NO_TRACE_MS, NEVER_SENT_MS } from "../supabase/functions/_shared/payment-reconcile.js";
import { applyStripePaymentEvent } from "../supabase/functions/_shared/stripe-events.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const quiet = { error() {}, log() {} };

describe("the page", () => {
  const method = { stripe_payment_method_id: "pm_1", bank_name: "Test Bank", last4: "6789" };
  test("a confirmation is frozen: amount, bank and balance can't change after it opens", () => {
    const c = openConfirmation({ method, amountCents: 50000, payableCents: 150000 });
    method.last4 = "0000";
    assert.throws(() => { "use strict"; c.amountCents = 130000; }, TypeError);
    assert.equal(c.method.last4, "6789");
    method.last4 = "6789";
  });
  test("each confirmation has its own reference, on old phones too", () => {
    assert.notEqual(openConfirmation({ method, amountCents: 1, payableCents: 1 }).reference, openConfirmation({ method, amountCents: 1, payableCents: 1 }).reference);
    const real = globalThis.crypto.randomUUID;
    globalThis.crypto.randomUUID = undefined;
    try { assert.match(newReference(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); } finally { globalThis.crypto.randomUUID = real; }
  });
  test("an open payment is remembered per tenant until its outcome is known", () => {
    rememberSubmission("t1", { reference: "r1", amountCents: 500 });
    assert.equal(openSubmission("t1").reference, "r1"); assert.equal(openSubmission("t2"), null);
    forgetSubmission("t1"); assert.equal(openSubmission("t1"), null);
  });
  test("only a clear answer counts as one; anything else is asked about, never sent again", () => {
    const kind = (httpStatus, body) => readAnswer({ httpStatus, body }).kind;
    assert.equal(kind(200, { status: "processing" }), "submitted"); assert.equal(kind(200, { status: "succeeded" }), "submitted");
    assert.equal(kind(200, {}), "lost"); assert.equal(kind(200, null), "lost"); assert.equal(kind(0, null), "lost");
    for (const s of [500, 502, 503, 504, 546, 408]) assert.equal(kind(s, null), "lost", String(s));
    assert.equal(kind(503, { error: "x", code: "unconfirmed" }), "unconfirmed"); assert.equal(kind(503, { error: "x", payment_intent_id: "pi" }), "unconfirmed");
    assert.equal(kind(409, { error: "x", code: "balance_changed" }), "balance_changed"); assert.equal(kind(409, { error: "x", code: "repeat_amount" }), "repeat");
    assert.equal(kind(400, { error: "Bank debit was declined" }), "refused"); assert.equal(kind(403, null), "lost");
  });
  test("a request that never answers is given up on, not left spinning", async () => {
    const r = await ask({ functions: { invoke: () => new Promise(() => {}) } }, {}, 10);
    assert.deepEqual(r, { httpStatus: 0, body: null });
  });
  test("finding out what happened only ever asks (check_only)", async () => {
    const bodies = []; const client = { functions: { invoke: async (_n, { body }) => { bodies.push(body); return { data: { state: bodies.length < 2 ? "unconfirmed" : "submitted", amount_cents: 500 }, error: null }; } } };
    assert.deepEqual(await findOutcome(client, "t1", "ref", [0, 0, 0]), { state: "submitted", amountCents: 500 });
    assert.equal(bodies.length, 2); assert.ok(bodies.every((b) => b.check_only === true && b.submission_id === "ref" && b.amount_cents === undefined));
    const dead = { functions: { invoke: async () => { throw new Error("offline"); } } };
    assert.equal((await findOutcome(dead, "t1", "ref", [0, 0])).state, "unreachable");
  });
  test("the pay screen sends the frozen confirmation and remembers it first", () => {
    const s = read("src/RentPaymentScreen.jsx"), pay = s.slice(s.indexOf("async function payNow"), s.indexOf("if (loadingMethod)"));
    assert.ok(pay.indexOf("rememberSubmission(") > 0 && pay.indexOf("rememberSubmission(") < pay.indexOf("ask(supabase"));
    assert.match(pay, /submission_id:\s+confirmed\.reference/); assert.match(pay, /expected_payable_cents: confirmed\.payableCents/);
    assert.doesNotMatch(s, /useEffect\(\(\) => \{ setAmountInput/);
  });
});

describe("settling an unconfirmed payment from Stripe's records", () => {
  const NOW = Date.UTC(2027, 0, 5, 12), HOUR = 3600e3;
  let slots, payments, stripeList, listError;
  const slot = (o = {}) => ({ id: "payrent:1", tenant_id: "t1", lease_id: "l1", status: "pending", submission_id: "s1", prior_submissions: [], amount_cents: 50000, payment_method_id: "pm_1", customer_id: "cus_1", context: "t1:pm_1:50000:1:0:0", created_at: new Date(NOW - 2 * HOUR).toISOString(), sent_at: new Date(NOW - 2 * HOUR).toISOString(), stripe_payment_intent_id: null, ...o });
  const pi = (o = {}) => ({ id: "pi_1", status: "processing", amount: 50000, customer: "cus_1", payment_method: "pm_1", created: Math.floor(NOW / 1000) - 7200, metadata: { tenant_id: "t1", unit_id: "u1", platform_fee_cents: "2500", owner_stripe_account: "acct_1", payment_token: "payrent:1" }, ...o });
  const db = { from(table) {
    const rows = table === "payments" ? payments : table === "payment_idempotency_tokens" ? slots : []; const f = []; let up = null;
    const hit = () => rows.filter((r) => f.every((g) => g(r)));
    const q = { select: () => q, limit: () => q, order: () => q, eq: (k, v) => { f.push((r) => r[k] === v); return q; }, in: (k, v) => { f.push((r) => v.includes(r[k])); return q; }, update: (x) => { up = x; return q; },
      upsert: async (items) => { for (const i of items) if (!rows.some((r) => r.stripe_payment_intent_id === i.stripe_payment_intent_id)) rows.push({ id: `p${rows.length}`, ...i }); return { error: null }; },
      maybeSingle: async () => ({ data: hit()[0] || null, error: null }), then: (ok, no) => { const h = hit(); if (up) h.forEach((r) => Object.assign(r, up)); return Promise.resolve({ data: h, error: null }).then(ok, no); } };
    return q; } };
  const stripeGet = async (p) => { if (listError) throw new Error("down"); if (p.startsWith("payment_intents?")) return { data: stripeList, has_more: false }; if (p.startsWith("payment_intents/")) return stripeList.find((x) => p.endsWith(x.id)); return {}; };
  const settle = (s, o = {}) => settleSubmission(s, { db, stripeGet, now: NOW, log: quiet, ...o });
  beforeEach(() => { slots = [slot()]; payments = []; stripeList = []; listError = false; });

  // Found with Stripe's test mode on 2026-12-23: while Stripe is still creating a payment it briefly lists it as waiting.
  // A roommate pressing Pay in that second cancelled it, and the first tenant had already been told it was submitted.
  test("a payment Stripe is still creating is never cancelled by someone else's request", async () => {
    const made = (secondsAgo) => Math.floor(NOW / 1000) - secondsAgo;
    for (const status of ["requires_confirmation", "requires_action", "requires_payment_method"]) {
      slots = [slot()]; let cancelled = 0; const stripeCancel = async (id) => { cancelled++; return { ...pi({ id }), status: "canceled" }; };
      stripeList = [pi({ status, created: made(2), metadata: { tenant_id: "t1", payment_token: slots[0].id } })];
      assert.equal((await settle(slots[0], { stripeCancel })).state, "unresolved", status); assert.equal(cancelled, 0); assert.equal(slots[0].status, "pending");
      stripeList[0].created = made(16 * 60);   // nobody can still be working on it: free the home
      assert.equal((await settle(slots[0], { stripeCancel })).state, "no_debit", status); assert.equal(cancelled, 1);
    }
  });
  test("once Stripe has answered that it is waiting, the next attempt may cancel it straight away", async () => {
    slots = [slot({ stripe_payment_intent_id: "pi_1", sent_at: new Date(NOW - 3000).toISOString() })]; stripeList = [pi({ status: "requires_action", created: Math.floor(NOW / 1000) - 3 })];
    assert.equal((await settle(slots[0], { stripeCancel: async (id) => ({ ...pi({ id }), status: "canceled" }) })).state, "no_debit");
  });
  test("a second attempt sent moments ago also protects an older payment", async () => {
    slots = [slot({ sent_at: new Date(NOW - 3000).toISOString() })]; let cancelled = 0;
    stripeList = [pi({ status: "requires_confirmation", metadata: { tenant_id: "t1", payment_token: slots[0].id } })];
    assert.equal((await settle(slots[0], { stripeCancel: async () => { cancelled++; return pi({ status: "canceled" }); } })).state, "unresolved"); assert.equal(cancelled, 0);
  });
  test("a payment cancelled at Stripe stops counting as on its way; one Modus never recorded is ignored", async () => {
    const ev = { type: "payment_intent.canceled", created: Math.floor(NOW / 1000), data: { object: pi({ status: "canceled" }) } };
    payments = [{ id: "p1", status: "pending", stripe_payment_intent_id: "pi_1" }];
    assert.equal((await applyStripePaymentEvent(ev, { db, stripeGet, log: quiet })).action, "failed"); assert.equal(payments[0].status, "failed");
    payments = []; assert.equal((await applyStripePaymentEvent(ev, { db, stripeGet, log: quiet })).action, "ignored");
    payments = [{ id: "p1", status: "paid", stripe_payment_intent_id: "pi_1" }]; await applyStripePaymentEvent(ev, { db, stripeGet, log: quiet }); assert.equal(payments[0].status, "paid");
  });

  test("found: recorded once with the fee, home and owner account Stripe has, and the slot closes", async () => {
    stripeList = [pi()]; assert.equal((await settle(slots[0])).state, "recorded"); await settle(slots[0]);
    assert.equal(payments.length, 1); assert.deepEqual([payments[0].amount_cents, payments[0].platform_fee_cents, payments[0].lease_id, payments[0].owner_stripe_account, payments[0].status], [50000, 2500, "l1", "acct_1", "pending"]);
    assert.equal(slots[0].status, "committed");
  });
  test("no trace: stays closed until Stripe can no longer receive the delayed request, then is freed", async () => {
    assert.equal((await settle(slots[0])).state, "unresolved"); assert.equal(slots[0].status, "pending");
    slots[0].created_at = new Date(NOW - NO_TRACE_MS + HOUR).toISOString(); assert.equal((await settle(slots[0])).state, "unresolved");
    slots[0].created_at = new Date(NOW - NO_TRACE_MS - 1000).toISOString(); assert.equal((await settle(slots[0])).state, "no_debit"); assert.equal(slots[0].status, "failed");
  });
  test("Stripe unreadable or its list incomplete: never freed, however old", async () => {
    slots[0].created_at = new Date(NOW - 90 * 24 * HOUR).toISOString(); listError = true;
    assert.equal((await settle(slots[0])).state, "unresolved"); assert.equal(slots[0].status, "pending");
    assert.equal((await settle(slots[0], { stripeGet: async () => ({ data: [], has_more: undefined, error: 1 }) })).state, "no_debit");   // a complete, empty list
    slots = [slot({ created_at: slots[0].created_at })]; assert.equal((await settle(slots[0], { stripeGet: async () => ({}) })).state, "unresolved");
  });
  test("a slot that was never sent is freed after 15 minutes; one from the old endpoint is not", async () => {
    const at = new Date(NOW - NEVER_SENT_MS - 1000).toISOString();
    slots = [slot({ sent_at: null, created_at: at })]; assert.equal((await settle(slots[0])).state, "no_debit");
    slots = [slot({ sent_at: null, submission_id: null, amount_cents: null, payment_method_id: null, created_at: at })]; assert.equal((await settle(slots[0])).state, "unresolved");
  });
  test("a payment from the old endpoint is matched by person, amount and bank; two candidates are left to a person", async () => {
    const bare = { ...pi().metadata, payment_token: undefined };
    slots = [slot({ submission_id: null, amount_cents: null, payment_method_id: null })]; stripeList = [pi({ metadata: bare })];
    assert.equal((await settle(slots[0])).state, "recorded");
    slots = [slot({ submission_id: null })]; payments = []; stripeList = [pi({ metadata: bare }), pi({ id: "pi_2", metadata: bare })];
    const r = await settle(slots[0]); assert.equal(r.state, "unresolved"); assert.match(r.reason, /more than one/); assert.equal(payments.length, 0);
  });
  test("an unrelated payment of the same customer is not taken for this one", async () => {
    stripeList = [pi({ id: "pi_x", metadata: { ...pi().metadata, payment_token: "payrent:other" } }), pi({ id: "pi_y", amount: 60000, metadata: { tenant_id: "t1" } })];
    assert.equal((await settle(slots[0])).state, "unresolved"); assert.equal(payments.length, 0);
  });
  test("waiting for the bank to be verified: cancelled at Stripe, then freed; if it can't be cancelled it stays closed", async () => {
    stripeList = [pi({ status: "requires_action" })];
    assert.equal((await settle(slots[0], { stripeCancel: async () => { throw new Error("no"); } })).state, "unresolved"); assert.equal(slots[0].status, "pending");
    assert.equal((await settle(slots[0], { stripeCancel: async (id) => ({ ...pi(), id, status: "canceled" }) })).state, "no_debit"); assert.equal(payments.length, 0);
  });
  test("Stripe's success message records a payment Modus missed; a declined one the tenant saw is not shown as a payment", async () => {
    const ev = (type, o) => ({ type, created: 1798891200, data: { object: pi(o) } });
    assert.equal((await applyStripePaymentEvent(ev("payment_intent.succeeded", { status: "succeeded" }), { db, stripeGet, log: quiet })).action, "paid");
    assert.equal(payments[0].status, "paid"); assert.equal(slots[0].status, "committed");
    slots = [slot({ status: "failed" })]; payments = [];
    assert.equal((await applyStripePaymentEvent(ev("payment_intent.payment_failed"), { db, stripeGet, log: quiet })).action, "ignored"); assert.equal(payments.length, 0);
    slots = [slot()]; await assert.rejects(() => applyStripePaymentEvent(ev("payment_intent.payment_failed"), { db, stripeGet, log: quiet }), /Stripe will retry/);
  });
  test("a reference pointing at another tenant's slot is not trusted", async () => {
    slots = [slot({ tenant_id: "t2" })];
    await assert.rejects(() => applyStripePaymentEvent({ type: "payment_intent.succeeded", created: 1, data: { object: pi() } }, { db, stripeGet, log: quiet }), /no payments row yet/); assert.equal(payments.length, 0);
  });
  test("the notice to management has the amount and a reference, and no tenant or bank detail", () => {
    const n = unconfirmedNotice(slot(), "no answer"); assert.match(n.subject, /\$500\.00/); assert.match(n.text, /payrent:1/); assert.doesNotMatch(n.text + n.html, /t1|pm_1|cus_1/);
  });
});

describe("the database change", () => {
  const up = read("supabase/migrations/STAGED_20261224000000_payment_submissions.sql"), down = read("supabase/migrations/ROLLBACK_STAGED_20261224000000_payment_submissions.sql");
  test("time alone never frees a slot, and only the server can use the slot functions", () => {
    assert.doesNotMatch(up, /set status = 'failed'|expires_at <=/i);
    assert.match(up, /revoke all on function public\.acquire_payment_token[\s\S]*from public, anon, authenticated;/);
    assert.match(up, /grant execute on function public\.my_unconfirmed_payment\(uuid\), public\.payment_submissions_to_review\(uuid\) to authenticated;/);
  });
  test("rolling back is refused while a payment is unconfirmed", () => assert.match(down, /where status = 'pending'[\s\S]*raise exception/));
});
