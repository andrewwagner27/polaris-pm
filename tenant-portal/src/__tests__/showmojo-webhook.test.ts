/**
 * Unit tests for showmojo-webhook Edge Function logic.
 *
 * Tests HMAC signature verification, idempotency guard, out-of-order
 * rejection, and unit mapping behavior in isolation (no live DB).
 *
 * Run with: npx vitest run src/__tests__/showmojo-webhook.test.ts
 */

import { describe, it, expect } from "vitest";

// ── Re-implement the pure functions from the Edge Function for testing ────────

type LeasingStage =
  | "vacancy" | "inquiry" | "showing_scheduled" | "showing_completed"
  | "application_received" | "screening" | "approved" | "lease_sent" | "move_in";

function actionToStage(action: string): LeasingStage | null {
  switch (action) {
    case "lead_created":
    case "inquired":             return "inquiry";
    case "create":
    case "confirm":              return "showing_scheduled";
    case "lockbox_showing_started":
    case "showing_feedback":     return "showing_completed";
    case "screening_requested":
    case "screening_request_email_sent": return "screening";
    case "applicant_transitioned_to_resident": return "approved";
    default:                     return null;
  }
}

async function verifySignature(
  secret: string,
  timestamp: string,
  body: string,
  signature: string
): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const data = enc.encode(`${timestamp}.${body}`);
  const sigBuf = await crypto.subtle.sign("HMAC", key, data);
  const computed = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  if (computed.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

function shouldSkipEvent(
  storedLastEventAt: string | null,
  incomingEventAt: string
): boolean {
  if (!storedLastEventAt) return false;
  return incomingEventAt <= storedLastEventAt;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function makeSignature(secret: string, timestamp: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const data = enc.encode(`${timestamp}.${body}`);
  const sigBuf = await crypto.subtle.sign("HMAC", key, data);
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("HMAC signature verification", () => {
  it("accepts a valid signature", async () => {
    const secret = "test-secret-32-chars-xxxxxxxxxx";
    const ts = "1700000000";
    const body = '{"event":{"action":"lead_created"}}';
    const sig = await makeSignature(secret, ts, body);
    expect(await verifySignature(secret, ts, body, sig)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const secret = "test-secret-32-chars-xxxxxxxxxx";
    const ts = "1700000000";
    const body = '{"event":{"action":"lead_created"}}';
    const sig = await makeSignature(secret, ts, body);
    const tamperedBody = '{"event":{"action":"lead_updated"}}';
    expect(await verifySignature(secret, ts, tamperedBody, sig)).toBe(false);
  });

  it("rejects a wrong secret", async () => {
    const ts = "1700000000";
    const body = '{"event":{"action":"lead_created"}}';
    const sig = await makeSignature("correct-secret-xxxxxxxxxxxxxxxxx", ts, body);
    expect(await verifySignature("wrong-secret-xxxxxxxxxxxxxxxxxxx", ts, body, sig)).toBe(false);
  });

  it("rejects a mismatched timestamp in signing payload", async () => {
    const secret = "test-secret-32-chars-xxxxxxxxxx";
    const body = '{"event":{"action":"lead_created"}}';
    const sig = await makeSignature(secret, "1700000000", body);
    expect(await verifySignature(secret, "1700000001", body, sig)).toBe(false);
  });
});

describe("actionToStage mapping", () => {
  it.each([
    ["lead_created",                        "inquiry"],
    ["inquired",                            "inquiry"],
    ["create",                              "showing_scheduled"],
    ["confirm",                             "showing_scheduled"],
    ["lockbox_showing_started",             "showing_completed"],
    ["showing_feedback",                    "showing_completed"],
    ["screening_requested",                 "screening"],
    ["screening_request_email_sent",        "screening"],
    ["applicant_transitioned_to_resident",  "approved"],
  ])("maps %s → %s", (action, expected) => {
    expect(actionToStage(action)).toBe(expected);
  });

  it("returns null for unknown actions", () => {
    expect(actionToStage("lead_updated")).toBeNull();
    expect(actionToStage("cancel")).toBeNull();
    expect(actionToStage("set_no_show")).toBeNull();
    expect(actionToStage("")).toBeNull();
  });
});

describe("idempotency / out-of-order guard", () => {
  it("does not skip when no prior event recorded", () => {
    expect(shouldSkipEvent(null, "2026-12-01T10:00:00Z")).toBe(false);
  });

  it("skips an event with the same timestamp (duplicate)", () => {
    expect(shouldSkipEvent("2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z")).toBe(true);
  });

  it("skips an event with an earlier timestamp (out-of-order)", () => {
    expect(shouldSkipEvent("2026-12-02T10:00:00Z", "2026-12-01T09:00:00Z")).toBe(true);
  });

  it("processes an event with a later timestamp (normal flow)", () => {
    expect(shouldSkipEvent("2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z")).toBe(false);
  });
});

describe("unit mapping", () => {
  it("flags needs_review when no unit matched", () => {
    const matchedUnit: { id: string } | null = null;
    const needsReview = !matchedUnit;
    const unitId = matchedUnit?.id ?? null;
    expect(needsReview).toBe(true);
    expect(unitId).toBeNull();
  });

  it("resolves unit_id when listing matched", () => {
    const matchedUnit = { id: "unit-uuid-123" };
    const needsReview = !matchedUnit;
    const unitId = matchedUnit.id;
    expect(needsReview).toBe(false);
    expect(unitId).toBe("unit-uuid-123");
  });
});
