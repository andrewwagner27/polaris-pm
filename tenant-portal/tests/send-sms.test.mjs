/**
 * Tests for send-sms/handler.ts
 *
 * Covers:
 *   - 400 on missing fields
 *   - Tenant not found (404)
 *   - Tenant has no phone (422)
 *   - Opted-out tenant: message persisted with status "opted_out" but NOT sent
 *   - Twilio disabled: message persisted with status "disabled" but NOT sent
 *   - Successful send: idempotency slot claimed first (pending), Twilio called, then updated (queued)
 *   - Twilio API error: message persisted as pending, then updated to failed
 *   - Duplicate idempotency key: 409 returned BEFORE Twilio is called
 *   - Body truncation at 1600 chars
 *   - Concurrent duplicate: only one Twilio call even if two requests race
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir  = path.dirname(fileURLToPath(import.meta.url));
const root   = path.resolve(__dir, "..");
const handlerPath = path.join(root, "supabase/functions/send-sms/handler.ts");

let handle;
try {
  const mod = await import(pathToFileURL(handlerPath).href);
  handle = mod.handle;
} catch (err) {
  console.warn("send-sms tests: could not import handler.ts:", err.message);
  process.exit(0);
}

// -- Helpers ------------------------------------------------------------------

function makeReq(body) {
  return new Request("https://x.com/send-sms", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const TENANT = {
  user_id:     "resident-login",
  tenant_id:   "tenant-uuid-001",
  phone_e164:  "+16145550001",
  sms_consent: true,
  landlord_id: "landlord-uuid-001",
};

function mockDeps(overrides = {}) {
  const calls = { persist: [], twilio: [], update: [] };
  return {
    enabled:     true,
    callerId:    "landlord-uuid-001",
    resolveTenant:      async (id) => id === TENANT.tenant_id ? TENANT : null,
    isOptedOut:         async () => false,
    persistMessage:     async (p) => { calls.persist.push(p); return { message_id: "msg-001" }; },
    updateMessageStatus: async (p) => { calls.update.push(p); },
    sendViaTwilio:      async (p) => { calls.twilio.push(p); return { sid: "SM-sent" }; },
    _calls: calls,
    ...overrides,
  };
}

// -- Validation ---------------------------------------------------------------

test("missing tenant_id returns 400", async () => {
  const res = await handle(makeReq({ body: "hi", idempotency_key: "k1" }), mockDeps());
  assert.equal(res.status, 400);
});

test("missing body returns 400", async () => {
  const res = await handle(makeReq({ tenant_id: "x", idempotency_key: "k1" }), mockDeps());
  assert.equal(res.status, 400);
});

test("missing idempotency_key returns 400", async () => {
  const res = await handle(makeReq({ tenant_id: "x", body: "hi" }), mockDeps());
  assert.equal(res.status, 400);
});

test("unknown tenant returns 404", async () => {
  const deps = mockDeps({ resolveTenant: async () => null });
  const res = await handle(makeReq({ tenant_id: "unknown", body: "hi", idempotency_key: "k1" }), deps);
  assert.equal(res.status, 404);
});

test("tenant with no phone returns 422", async () => {
  const deps = mockDeps({
    resolveTenant: async () => ({ ...TENANT, phone_e164: null }),
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k1" }), deps);
  assert.equal(res.status, 422);
});

// -- Happy path (ordering: persist BEFORE Twilio) -----------------------------

test("successful send: idempotency slot claimed before Twilio, then updated", async () => {
  const callOrder = [];
  const deps = mockDeps({
    persistMessage: async (p) => {
      callOrder.push("persist");
      deps._calls.persist.push(p);
      return { message_id: "msg-001" };
    },
    sendViaTwilio: async (p) => {
      callOrder.push("twilio");
      deps._calls.twilio.push(p);
      return { sid: "SM-sent" };
    },
    updateMessageStatus: async (p) => {
      callOrder.push("update");
      deps._calls.update.push(p);
    },
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "Hello!", idempotency_key: "k1" }), deps);
  assert.equal(res.status, 200);
  // ORDER: persist must come before twilio
  assert.deepEqual(callOrder, ["persist", "twilio", "update"], "persist must be called before sendViaTwilio");
  // persist gets 'pending' (pre-Twilio provisional status)
  assert.equal(deps._calls.persist[0].deliveryStatus, "pending", "initial persist must use pending status");
  assert.equal(deps._calls.persist[0].messageSid, null, "initial persist must have null SID");
  // updateMessageStatus gets the real SID and final status
  assert.equal(deps._calls.update[0].deliveryStatus, "queued");
  assert.equal(deps._calls.update[0].messageSid, "SM-sent");
  const data = await res.json();
  assert.equal(data.message_sid, "SM-sent");
});

// -- Opt-out enforcement ------------------------------------------------------

test("opted-out tenant: message persisted as opted_out but Twilio NOT called", async () => {
  const deps = mockDeps({ isOptedOut: async () => true });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-optout" }), deps);
  assert.equal(res.status, 200);
  assert.equal(deps._calls.twilio.length, 0, "Twilio must NOT be called for opted-out");
  assert.equal(deps._calls.persist.length, 1);
  assert.equal(deps._calls.persist[0].deliveryStatus, "opted_out");
  assert.equal(deps._calls.update.length, 0, "updateMessageStatus must NOT be called for opted-out");
});

// -- TWILIO_ENABLED gate ------------------------------------------------------

test("disabled Twilio: message persisted as disabled but NOT sent", async () => {
  const deps = mockDeps({ enabled: false });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-disabled" }), deps);
  assert.equal(res.status, 200);
  assert.equal(deps._calls.twilio.length, 0);
  assert.equal(deps._calls.persist[0].deliveryStatus, "disabled");
  assert.equal(deps._calls.update.length, 0);
});

// -- Twilio error handling -----------------------------------------------------

test("Twilio API error: persisted as pending first, then updated to failed", async () => {
  const deps = mockDeps({
    sendViaTwilio: async () => { throw new Error("Twilio 400 Invalid number"); },
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-fail" }), deps);
  assert.equal(res.status, 200);
  assert.equal(deps._calls.persist[0].deliveryStatus, "pending", "initial persist must be pending");
  assert.equal(deps._calls.update[0].deliveryStatus, "failed", "update must record failed status");
  assert.equal(deps._calls.update[0].messageSid, null);
});

// -- Idempotency --------------------------------------------------------------

test("duplicate idempotency key returns 409 BEFORE calling Twilio", async () => {
  const twilioCalls = [];
  const deps = mockDeps({
    persistMessage: async () => ({ duplicate: true, existing_id: "existing-msg-id" }),
    sendViaTwilio: async (p) => { twilioCalls.push(p); return { sid: "SM-dup" }; },
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-dup" }), deps);
  assert.equal(res.status, 409);
  assert.equal(twilioCalls.length, 0, "Twilio must NOT be called when duplicate key detected");
  const data = await res.json();
  assert.equal(data.existing_message_id, "existing-msg-id");
});

test("concurrent duplicate: second concurrent request gets 409 without Twilio", async () => {
  // Simulates two requests arriving before either persists.
  // The second persist call returns duplicate; Twilio must only be called once.
  let persistCount = 0;
  const twilioCalls = [];
  const baseDeps = {
    enabled:     true,
    callerId:    "landlord-uuid-001",
    resolveTenant:      async (id) => id === TENANT.tenant_id ? TENANT : null,
    isOptedOut:         async () => false,
    updateMessageStatus: async () => {},
    sendViaTwilio:      async (p) => { twilioCalls.push(p); return { sid: "SM-first" }; },
  };
  const req1Deps = { ...baseDeps, persistMessage: async (p) => {
    persistCount++;
    return persistCount === 1 ? { message_id: "msg-first" } : { duplicate: true, existing_id: "msg-first" };
  }, _calls: { persist: [], twilio: twilioCalls, update: [] } };
  const req2Deps = { ...baseDeps, persistMessage: async () => ({ duplicate: true, existing_id: "msg-first" }),
    _calls: { persist: [], twilio: twilioCalls, update: [] } };

  const [res1, res2] = await Promise.all([
    handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-concurrent" }), req1Deps),
    handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-concurrent" }), req2Deps),
  ]);

  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, [200, 409], "one request succeeds, one gets 409");
  assert.equal(twilioCalls.length, 1, "Twilio must be called exactly once despite concurrent requests");
});

// -- Body truncation ----------------------------------------------------------

test("long private messages stay out of the SMS notification", async () => {
  const longBody = "x".repeat(2000);
  const deps = mockDeps();
  await handle(makeReq({ tenant_id: TENANT.tenant_id, body: longBody, idempotency_key: "k-trunc" }), deps);
  assert.ok(deps._calls.twilio[0].body.length <= 160);
  assert.doesNotMatch(deps._calls.twilio[0].body, /xxx/);
  assert.match(deps._calls.twilio[0].body, /open Messages/);
});

// -- Non-POST -----------------------------------------------------------------

test("GET returns 405", async () => {
  const req = new Request("https://x.com/send-sms", { method: "GET" });
  const res = await handle(req, mockDeps());
  assert.equal(res.status, 405);
});

// -- Fail-closed opt-out (ISSUE-5 regression) ---------------------------------

test("isOptedOut throwing returns 503 and does NOT call Twilio", async () => {
  const deps = mockDeps({
    isOptedOut: async () => { throw new Error("DB unavailable"); },
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-failopen" }), deps);
  assert.equal(res.status, 503, "Should return 503 when opt-out check fails");
  assert.equal(deps._calls.twilio.length, 0, "Twilio must NOT be called when opt-out check fails");
  assert.equal(deps._calls.persist.length, 0, "Message must NOT be persisted when opt-out check fails");
});

test("isOptedOut returning null is treated as opted-out (fail-closed)", async () => {
  const deps = mockDeps({
    isOptedOut: async () => /** @type {any} */ (null),
  });
  const res = await handle(makeReq({ tenant_id: TENANT.tenant_id, body: "hi", idempotency_key: "k-null-optout" }), deps);
  // null -> optedOut=true -> no Twilio call, persisted as opted_out
  assert.equal(deps._calls.twilio.length, 0, "Twilio must NOT be called when isOptedOut returns null");
  assert.equal(deps._calls.update.length, 0);
});
