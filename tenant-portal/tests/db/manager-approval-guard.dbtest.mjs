/**
 * manager-approval-guard.dbtest.mjs
 *
 * Regression tests for the manager_approval_response_guard() fix (ISSUE-3).
 *
 * Covers:
 *   1. Manager CANNOT change non-allowlisted fields (title, description, amount, etc.)
 *   2. Manager CANNOT post a response when status != 'info_requested'
 *   3. Manager response accepted when status = 'info_requested'
 *   4. manager_responded_at is server-stamped (caller-supplied value is ignored)
 *   5. approved->declined transition is blocked
 *   6. declined->approved transition is blocked
 *   7. Owner can approve after manager responds (info_requested -> approved)
 *
 * Run: PGHOST=127.0.0.1 PGPORT=54322 PGDATABASE=postgres node --test tests/db/manager-approval-guard.dbtest.mjs
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const env = {
  ...process.env,
  PGHOST:     process.env.PGHOST     || "localhost",
  PGPORT:     process.env.PGPORT     || "55432",
  PGUSER:     process.env.PGUSER     || "postgres",
  PGPASSWORD: process.env.PGPASSWORD || "postgres",
  PGDATABASE: process.env.PGDATABASE || "modus_manager_test",
};

const WIN_PSQL = [
  "C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe",
  "C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe",
];
const PSQL = process.env.PSQL_CMD ||
  (process.platform === "win32" ? WIN_PSQL.find(p => existsSync(p)) || "psql" : "psql");

function tryPsql(sql) {
  try {
    return execFileSync(PSQL, ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
      { env, encoding: "utf8" }).trim();
  } catch (e) {
    return { error: String(e.stderr || e.message) };
  }
}

const psql  = (sql) => { const r = tryPsql(sql); if (r?.error) throw new Error(r.error); return r; };

// Extract the first UUID from psql output (handles CRLF and extra "SET"/"INSERT 0 N" noise).
function extractUuid(output) {
  const m = String(output).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!m) throw new Error(`No UUID found in psql output: ${output}`);
  return m[0];
}

const OWNER   = "d1000000-0000-0000-0000-000000000001";
const MANAGER = "d2000000-0000-0000-0000-000000000001";
const PROP    = "d3000000-0000-0000-0000-000000000001";
let REQUEST_ID;

const asUser = (uid, sql) =>
  psql(`BEGIN;
SET LOCAL request.jwt.claims = '{"sub":"${uid}","role":"authenticated"}';
SET LOCAL role = authenticated;
${sql};
COMMIT;`);

const asUserTry = (uid, sql) =>
  tryPsql(`BEGIN;
SET LOCAL request.jwt.claims = '{"sub":"${uid}","role":"authenticated"}';
SET LOCAL role = authenticated;
${sql};
COMMIT;`);

describe("manager_approval_response_guard -- strict allowlist", () => {
  before(() => {
    psql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${OWNER}',   'guard-owner@test.invalid'),
        ('${MANAGER}', 'guard-mgr@test.invalid')
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

      INSERT INTO public.profiles (id, role) VALUES
        ('${OWNER}',   'landlord'),
        ('${MANAGER}', 'manager')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

      INSERT INTO public.properties (id, name, address, city, state, zip, owner_email) VALUES
        ('${PROP}', 'Guard Property', '1 Guard St', 'Testville', 'TX', '00099', 'guard-owner@test.invalid')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.manager_property_assignments (manager_user_id, property_id, assigned_by) VALUES
        ('${MANAGER}', '${PROP}', '${OWNER}')
      ON CONFLICT DO NOTHING;

      DELETE FROM public.manager_approval_requests WHERE property_id = '${PROP}';
    `);

    // Create approval request as postgres superuser (guard trigger only fires on UPDATE).
    REQUEST_ID = extractUuid(psql(`
      INSERT INTO public.manager_approval_requests
        (property_id, submitted_by, kind, title, status)
      VALUES
        ('${PROP}', '${MANAGER}', 'fee_waiver', 'Test Request', 'pending')
      RETURNING id;
    `));
  });

  it("1. Manager cannot change title (non-allowlisted field)", () => {
    const r = asUserTry(MANAGER,
      `UPDATE public.manager_approval_requests SET title = 'HACKED' WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(r?.error, "Should be blocked");
    assert.match(r.error, /managers may only update manager_response/);
  });

  it("2. Manager cannot change amount_cents", () => {
    const r = asUserTry(MANAGER,
      `UPDATE public.manager_approval_requests SET amount_cents = 99999 WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(r?.error, "Should be blocked");
  });

  it("3. Manager cannot respond when status = 'pending'", () => {
    const r = asUserTry(MANAGER,
      `UPDATE public.manager_approval_requests SET manager_response = 'Here is info' WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(r?.error, "Should be blocked when not info_requested");
    assert.match(r.error, /info_requested/);
  });

  it("4. Manager can respond when status = 'info_requested'", () => {
    // Owner moves to info_requested.
    asUser(OWNER,
      `UPDATE public.manager_approval_requests SET status = 'info_requested' WHERE id = '${REQUEST_ID}'`
    );
    // Manager responds.
    asUser(MANAGER,
      `UPDATE public.manager_approval_requests SET manager_response = 'Here is the info' WHERE id = '${REQUEST_ID}'`
    );
    const row = psql(
      `SELECT manager_response, manager_responded_at FROM public.manager_approval_requests WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(row.includes("Here is the info"), "Response should be saved");
  });

  it("5. manager_responded_at is server-stamped (caller-supplied value ignored)", () => {
    // Reset to info_requested for a new response test.
    psql(`UPDATE public.manager_approval_requests SET status = 'info_requested', manager_response = NULL WHERE id = '${REQUEST_ID}'`);
    asUser(MANAGER,
      `UPDATE public.manager_approval_requests
       SET manager_response = 'Again', manager_responded_at = '2000-01-01 00:00:00+00'
       WHERE id = '${REQUEST_ID}'`
    );
    const ts = psql(
      `SELECT manager_responded_at FROM public.manager_approval_requests WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(!ts.includes("2000-01-01"), "Caller-supplied timestamp should be overwritten by now()");
  });

  it("6. Owner can approve after manager responds", () => {
    asUser(OWNER,
      `UPDATE public.manager_approval_requests SET status = 'approved' WHERE id = '${REQUEST_ID}'`
    );
    const status = psql(`SELECT status FROM public.manager_approval_requests WHERE id = '${REQUEST_ID}'`);
    assert.equal(status, "approved");
  });

  it("7. approved->declined transition is blocked", () => {
    const r = asUserTry(OWNER,
      `UPDATE public.manager_approval_requests SET status = 'declined' WHERE id = '${REQUEST_ID}'`
    );
    assert.ok(r?.error, "approved->declined should be blocked");
    assert.match(r.error, /invalid transition/);
  });

  it("8. declined->approved transition is blocked", () => {
    // Insert a fresh 'declined' request directly (bypass guard; trigger only fires on UPDATE).
    const rid2 = extractUuid(psql(`
      INSERT INTO public.manager_approval_requests
        (property_id, submitted_by, kind, title, status)
      VALUES
        ('${PROP}', '${MANAGER}', 'fee_waiver', 'Declined Request', 'declined')
      RETURNING id;
    `));

    const r = asUserTry(OWNER,
      `UPDATE public.manager_approval_requests SET status = 'approved' WHERE id = '${rid2}'`
    );
    assert.ok(r?.error, "declined->approved should be blocked");
    assert.match(r.error, /invalid transition/);

    psql(`DELETE FROM public.manager_approval_requests WHERE id = '${rid2}'`);
  });

  after(() => {
    // Disable user-defined triggers to clear FK-constrained audit log entries.
    psql(`ALTER TABLE public.manager_audit_log DISABLE TRIGGER USER`);
    psql(`DELETE FROM public.manager_audit_log WHERE property_id = '${PROP}'`);
    psql(`ALTER TABLE public.manager_audit_log ENABLE TRIGGER USER`);
    psql(`
      DELETE FROM public.manager_approval_requests WHERE property_id = '${PROP}';
      DELETE FROM public.manager_property_assignments WHERE manager_user_id = '${MANAGER}';
      DELETE FROM public.properties WHERE id = '${PROP}';
      DELETE FROM public.profiles WHERE id IN ('${OWNER}', '${MANAGER}');
      DELETE FROM auth.users WHERE email IN ('guard-owner@test.invalid', 'guard-mgr@test.invalid');
    `);
  });
});
