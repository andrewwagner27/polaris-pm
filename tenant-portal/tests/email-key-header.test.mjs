// tests/email-key-header.test.mjs
// The real sender with a stand-in for the network that builds the request headers the way fetch does. The follow-up
// tests replace the sender itself, which is why they never saw that "8am–12pm" can't go in a header.
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fakeSupabase } from "./helpers/fakeSupabase.mjs";
import { sendEmail } from "../api/_lib/email.js";
import { sweepCompletionFollowups, handleCompletionReply } from "../api/_lib/maintenanceFollowup.js";

const H = 60 * 60 * 1000, T0 = Date.parse("2026-11-22T18:00:00Z");
const saved = { fetch: globalThis.fetch, key: process.env.RESEND_API_KEY, env: process.env.VERCEL_ENV };
let calls, db, clock;

beforeEach(() => {
  calls = []; clock = T0;
  process.env.RESEND_API_KEY = "re_test_dummy"; process.env.VERCEL_ENV = "production";   // nothing leaves: fetch is replaced
  globalThis.fetch = async (url, init) => {
    const headers = new Headers(init.headers);                    // throws on a character a header can't carry, as fetch does
    calls.push({ key: headers.get("idempotency-key"), ...JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: `re_${calls.length}` }), { status: 200 });
  };
  fakeSupabase.now = () => clock;
  db = fakeSupabase({ maintenance_requests: [], maintenance_comments: [], messages: [], vendors: [] });
});
afterEach(() => {
  globalThis.fetch = saved.fetch;
  for (const [k, v] of [["RESEND_API_KEY", saved.key], ["VERCEL_ENV", saved.env]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const ticket = (over = {}) => ({ id: "11111111-1111-4111-8111-111111111111", tenant_id: "t1", title: "Ceiling leak", description: "Drip", status: "in_progress",
  is_emergency: false, scheduled_date: "2026-11-21", scheduled_time: "Morning (8am–12pm)", vendor_name: null, vendor_email: null, vendor_token: null,
  created_at: "2026-11-20T12:00:00Z", updated_at: "2026-11-21T12:00:00Z",
  tenants: { id: "t1", name: "Pilot Tenant", email: "tenant@test.invalid", user_id: "u1", archived: false },
  units: { unit_number: "2", property_id: "p1", properties: { name: "Test Manor" } }, ...over });
const opts = () => ({ db, env: { LANDLORD_EMAIL: "manager@test.invalid" }, now: () => clock, retryDelayMs: 0 });
const notes = () => db.tables.maintenance_comments.map((c) => c.body).join("\n");
const mail = { to: "a@test.invalid", subject: "S", html: "<p>x</p>" };
const keyFor = async (idempotencyKey) => { const r = await sendEmail({ ...mail, idempotencyKey }); assert.equal(r.outcome, "sent", r.error); return calls.at(-1).key; };

describe("repair follow-up emails leave the building", () => {
  for (const window of ["Morning (8am–12pm)", "Afternoon (12pm–5pm)", "Evening (5pm–8pm)"]) {
    test(`${window}: the check, the reminder and the no-reply notice are all sent, once each`, async () => {
      db.tables.maintenance_requests.push(ticket({ scheduled_time: window }));
      clock = T0 + 12 * H; await sweepCompletionFollowups(opts()); await sweepCompletionFollowups(opts());
      clock += 25 * H; await sweepCompletionFollowups(opts()); await sweepCompletionFollowups(opts());
      clock += 25 * H; await sweepCompletionFollowups(opts()); await sweepCompletionFollowups(opts());
      assert.deepEqual(calls.map((c) => c.to[0]), ["tenant@test.invalid", "tenant@test.invalid", "manager@test.invalid"], notes());
      assert.equal(new Set(calls.map((c) => c.key)).size, 3);
      assert.doesNotMatch(notes(), /FAILED|NOT CONFIRMED/i);
    });
  }
  test("management is e-mailed when the tenant says nobody came", async () => {
    db.tables.maintenance_requests.push(ticket());
    await sweepCompletionFollowups(opts());
    await handleCompletionReply({ ...opts(), tenantId: "t1", message: "Nobody showed up" });
    assert.match(calls.at(-1).subject, /didn't arrive/); assert.equal(calls.at(-1).to[0], "manager@test.invalid");
  });
  test("a check already recorded on a ticket is recognised, so nobody is asked twice", async () => {
    db.tables.maintenance_requests.push(ticket());
    db.tables.maintenance_comments.push({ id: "n1", request_id: ticket().id, author_type: "system", author_name: "Modus notifications", author_id: null, created_at: new Date(T0 - H).toISOString(),
      body: "[followup appt:2026-11-21|Morning(8am–12pm) asked] Asked the tenant to confirm the repair (scheduled visit passed)." });
    const r = await sweepCompletionFollowups(opts());
    assert.equal(r.asked, 0); assert.equal(calls.length, 0);
  });
});

describe("the key sent to the email provider", () => {
  test("ordinary keys are unchanged", async () => {
    for (const k of ["late-fee/abc/t1", "followup:1:done:c-1:ask:0123456789abcdef", "x".repeat(256)]) assert.equal(await keyFor(k), k);
  });
  test("the same key always gives the same header, and different keys never share one", async () => {
    const a = await keyFor("v:8am–12pm:ask");
    assert.equal(await keyFor("v:8am–12pm:ask"), a);
    assert.match(a, /^[\x21-\x7e]{1,256}$/);
    assert.notEqual(await keyFor("v:8am—12pm:ask"), a); assert.notEqual(await keyFor("v:8am-12pm:ask"), a);
  });
  test("a key that is too long keeps its difference at the end", async () => {
    const a = await keyFor("x".repeat(300) + "a"), b = await keyFor("x".repeat(300) + "b");
    assert.notEqual(a, b); assert.ok(a.length <= 256 && b.length <= 256);
  });
});
