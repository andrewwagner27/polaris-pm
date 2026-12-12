/**
 * manager-revocation.dbtest.mjs
 *
 * Regression tests for the scoped revoke_manager_role() fix (ISSUE-2).
 *
 * Run with local Supabase:
 *   PGHOST=127.0.0.1 PGPORT=54322 PGDATABASE=postgres node --test tests/db/manager-revocation.dbtest.mjs
 *
 * COVERAGE:
 *   1. Owner A can revoke a manager from their own properties.
 *   2. Owner B's assignment is preserved after Owner A revokes.
 *   3. Manager role is NOT demoted while Owner B's assignment remains.
 *   4. Owner A's invitation is revoked; Owner B's is untouched.
 *   5. Unrelated landlord cannot revoke another owner's manager.
 *   6. Role demoted to tenant only when ALL assignments gone.
 *   7. Function is idempotent: calling twice by same owner succeeds silently.
 *   8. Audit log entries written for each successful revocation.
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
  "C:\\Program Files\\PostgreSQL\\15\\bin\\psql.exe",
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
const count = (sql) => parseInt(psql(`SELECT count(*) FROM (${sql}) t`), 10);

// UUIDs are deterministic for reproducibility.
// OWNER_B: ab000000 avoids collision with QA seed b0000000=owner@mgr.test
// OWNER_C: ac000000 with unique test email to avoid collision with c0000000=owner-c@test.invalid
const OWNER_A = "a0000000-0000-0000-0000-000000000001";
const OWNER_B = "ab000000-0000-0000-0000-000000000001";
const MANAGER = "cc000000-0000-0000-0000-000000000001";
const PROP_A  = "dd000000-0000-0000-0000-000000000001";
const PROP_B  = "ee000000-0000-0000-0000-000000000001";
const OWNER_C = "ac000000-0000-0000-0000-000000000001";
const OWNER_C_EMAIL = "owner-c-revtest@test.invalid";

// Set session user for RLS / auth.uid().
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

describe("revoke_manager_role() -- scoped revocation", () => {
  before(() => {
    // Clean up any leftovers from previous runs before seeding.
    // manager_audit_log is append-only; use DISABLE TRIGGER USER to bypass for cleanup.
    psql(`ALTER TABLE public.manager_audit_log DISABLE TRIGGER USER`);
    psql(`
      DELETE FROM public.manager_audit_log WHERE target_user_id = '${MANAGER}';
      DELETE FROM public.manager_invitations WHERE email = 'manager@test.invalid';
      DELETE FROM public.manager_property_assignments WHERE manager_user_id = '${MANAGER}';
      DELETE FROM public.properties WHERE id IN ('${PROP_A}', '${PROP_B}');
    `);
    psql(`ALTER TABLE public.manager_audit_log ENABLE TRIGGER USER`);

    // Seed: two landlords, one manager assigned to both.
    psql(`
      -- auth.users (upsert to handle re-runs)
      INSERT INTO auth.users (id, email) VALUES
        ('${OWNER_A}', 'owner-a@test.invalid'),
        ('${OWNER_B}', 'owner-b@test.invalid'),
        ('${MANAGER}', 'manager@test.invalid')
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

      -- profiles (no full_name column in production schema)
      INSERT INTO public.profiles (id, role) VALUES
        ('${OWNER_A}', 'landlord'),
        ('${OWNER_B}', 'landlord'),
        ('${MANAGER}', 'manager')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

      -- properties (address/city/state/zip are NOT NULL)
      INSERT INTO public.properties (id, name, address, city, state, zip, owner_email) VALUES
        ('${PROP_A}', 'Property A', '1 Test St', 'Testville', 'TX', '00001', 'owner-a@test.invalid'),
        ('${PROP_B}', 'Property B', '2 Test St', 'Testville', 'TX', '00002', 'owner-b@test.invalid')
      ON CONFLICT (id) DO NOTHING;

      -- assignments
      INSERT INTO public.manager_property_assignments (manager_user_id, property_id, assigned_by) VALUES
        ('${MANAGER}', '${PROP_A}', '${OWNER_A}'),
        ('${MANAGER}', '${PROP_B}', '${OWNER_B}')
      ON CONFLICT DO NOTHING;

      -- invitations (one accepted from each owner; deleted above, so fresh inserts)
      INSERT INTO public.manager_invitations (invited_by, email, status, accepted_by) VALUES
        ('${OWNER_A}', 'manager@test.invalid', 'accepted', '${MANAGER}'),
        ('${OWNER_B}', 'manager@test.invalid', 'accepted', '${MANAGER}');
    `);
  });

  it("1. Owner A can revoke manager from their own property", () => {
    asUser(OWNER_A, `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`);
    const remaining = count(
      `SELECT 1 FROM public.manager_property_assignments
       WHERE manager_user_id = '${MANAGER}' AND property_id = '${PROP_A}'`
    );
    assert.equal(remaining, 0, "PROP_A assignment should be deleted by Owner A");
  });

  it("2. Owner B's assignment is preserved after Owner A revokes", () => {
    const remaining = count(
      `SELECT 1 FROM public.manager_property_assignments
       WHERE manager_user_id = '${MANAGER}' AND property_id = '${PROP_B}'`
    );
    assert.equal(remaining, 1, "PROP_B assignment (Owner B's) should NOT be deleted");
  });

  it("3. Manager role is NOT demoted while Owner B's assignment remains", () => {
    const role = psql(
      `SELECT role FROM public.profiles WHERE id = '${MANAGER}'`
    );
    assert.equal(role, "manager", "Role should still be manager while PROP_B assignment exists");
  });

  it("4. Owner A's invitation is revoked; Owner B's is untouched", () => {
    const aRevoked = count(
      `SELECT 1 FROM public.manager_invitations
       WHERE accepted_by = '${MANAGER}' AND invited_by = '${OWNER_A}' AND status = 'revoked'`
    );
    const bAccepted = count(
      `SELECT 1 FROM public.manager_invitations
       WHERE accepted_by = '${MANAGER}' AND invited_by = '${OWNER_B}' AND status = 'accepted'`
    );
    assert.equal(aRevoked,  1, "Owner A invitation should be revoked");
    assert.equal(bAccepted, 1, "Owner B invitation should remain accepted");
  });

  it("5. Unrelated landlord (Owner C) cannot revoke Owner B's manager", () => {
    // Owner C has no properties assigned to MANAGER.
    psql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${OWNER_C}', '${OWNER_C_EMAIL}')
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
      INSERT INTO public.profiles (id, role) VALUES
        ('${OWNER_C}', 'landlord')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;
    `);
    const result = asUserTry(OWNER_C,
      `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`
    );
    assert.ok(result?.error, "Owner C (unrelated) should NOT be able to revoke the manager");
    assert.match(result.error, /do not own any properties/, "Error should mention ownership");
  });

  it("6. Owner B revokes: role demoted to tenant after last assignment removed", () => {
    asUser(OWNER_B, `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`);
    const role = psql(`SELECT role FROM public.profiles WHERE id = '${MANAGER}'`);
    assert.equal(role, "tenant", "Role should be demoted to tenant when no assignments remain");
  });

  it("7. revoke_manager_role() is idempotent (calling again succeeds silently)", () => {
    // Owner A already revoked in test 1; audit log exists. Second call must be a no-op.
    const result = asUserTry(OWNER_A, `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`);
    assert.equal(result?.error, undefined, "Repeat call by original owner should succeed silently");
  });

  it("8. Audit log entries written for Owner A and Owner B revocations", () => {
    const entries = count(
      `SELECT 1 FROM public.manager_audit_log
       WHERE action = 'manager_role_revoked' AND target_user_id = '${MANAGER}'`
    );
    assert.ok(entries >= 2, `Expected >=2 audit entries, got ${entries}`);
  });

  after(() => {
    // manager_audit_log is append-only (user trigger); DISABLE TRIGGER USER bypasses it.
    psql(`ALTER TABLE public.manager_audit_log DISABLE TRIGGER USER`);
    psql(`
      DELETE FROM public.manager_audit_log WHERE target_user_id = '${MANAGER}';
      DELETE FROM public.manager_invitations WHERE email = 'manager@test.invalid';
      DELETE FROM public.manager_property_assignments WHERE manager_user_id = '${MANAGER}';
      DELETE FROM public.properties WHERE id IN ('${PROP_A}', '${PROP_B}');
      DELETE FROM public.profiles WHERE id IN ('${OWNER_A}', '${OWNER_B}', '${MANAGER}', '${OWNER_C}');
      DELETE FROM auth.users WHERE id IN ('${OWNER_A}', '${OWNER_B}', '${MANAGER}', '${OWNER_C}');
    `);
    psql(`ALTER TABLE public.manager_audit_log ENABLE TRIGGER USER`);
  });
});
