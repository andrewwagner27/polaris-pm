// tests/ai-authority-guard.test.mjs
// Regression tests for WS3D: AI authority restrictions.
// Verifies that requiresEscalation() correctly identifies AI output that
// crosses management authority boundaries.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { requiresEscalation, PROHIBITED_ACTIONS, ESCALATION_NOTICE } from "../src/lib/aiAuthorityGuard.js";

describe("aiAuthorityGuard: clean responses pass through", () => {
  test("informational response about rent does not trigger escalation", () => {
    const r = requiresEscalation("Your rent is due on the 1st of each month. The amount is $1,500.");
    assert.equal(r, null);
  });

  test("maintenance update does not trigger escalation", () => {
    const r = requiresEscalation("I've logged your maintenance request. A contractor will be in touch within 48 hours.");
    assert.equal(r, null);
  });

  test("empty string does not trigger escalation", () => {
    assert.equal(requiresEscalation(""), null);
    assert.equal(requiresEscalation(null), null);
  });
});

describe("aiAuthorityGuard: prohibited actions are detected", () => {
  test("waive rent", () => {
    const r = requiresEscalation("I can waive your rent for this month given the circumstances.");
    assert.ok(r, "Should detect rent waiver");
    assert.equal(r.id, "waive_rent");
  });

  test("waive late fee", () => {
    const r = requiresEscalation("We'll waive the late fee this time.");
    assert.ok(r);
    assert.equal(r.id, "waive_rent");
  });

  test("grant payment extension", () => {
    const r = requiresEscalation("I can extend your due date to the 15th.");
    assert.ok(r);
    assert.equal(r.id, "grant_extension");
  });

  test("modify lease terms", () => {
    const r = requiresEscalation("Your lease has been amended to allow pets.");
    assert.ok(r);
    assert.equal(r.id, "modify_lease");
  });

  test("approve early termination", () => {
    const r = requiresEscalation("I can approve an early termination of your lease.");
    assert.ok(r);
    assert.equal(r.id, "approve_termination");
  });

  test("authorize rent withholding", () => {
    const r = requiresEscalation("You can withhold rent until the repairs are completed.");
    assert.ok(r);
    assert.equal(r.id, "authorize_withholding");
  });

  test("issue eviction notice", () => {
    const r = requiresEscalation("This message serves as your eviction notice effective immediately.");
    assert.ok(r);
    assert.equal(r.id, "issue_eviction");
  });

  test("admit liability", () => {
    const r = requiresEscalation("That was our fault and we are responsible for the damage.");
    assert.ok(r);
    assert.equal(r.id, "admit_liability");
  });

  test("approve rent credit", () => {
    const r = requiresEscalation("I'll approve a rent credit of $200 for the inconvenience.");
    assert.ok(r);
    assert.equal(r.id, "approve_compensation");
  });
});

describe("aiAuthorityGuard: metadata", () => {
  test("all prohibited actions have an id and patterns", () => {
    for (const action of PROHIBITED_ACTIONS) {
      assert.ok(action.id, `Missing id on action: ${JSON.stringify(action)}`);
      assert.ok(action.label, `Missing label on action: ${action.id}`);
      assert.ok(Array.isArray(action.patterns) && action.patterns.length > 0, `No patterns on action: ${action.id}`);
    }
  });

  test("ESCALATION_NOTICE is a non-empty string", () => {
    assert.ok(typeof ESCALATION_NOTICE === "string" && ESCALATION_NOTICE.length > 20);
  });
});
