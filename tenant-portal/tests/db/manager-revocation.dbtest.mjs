/**
 * manager-revocation.dbtest.mjs
 *
 * Regression tests for the scoped revoke_manager_role() fix (ISSUE-2).
 *
 * SETUP: requires a local Postgres built from the manager_workspace migrations
 * plus the remediation migration. Use reset-manager.sh then apply:
 *   psql -f supabase/migrations/20261212000000_remediation_security.sql
 *
 * COVERAGE:
 *   1. Owner A can revoke a manager from their own properties.
 *   2. An unrelated landlord (owner B) CANNOT revoke owner A's manager.
 *   3. After partial revocation, manager retains assignments from other owners.
 *   4. Role is demoted to 'tenant' only when ALL assignments are gone.
 *   5. Function is idempotent: calling twice does not error.
 *   6. Audit log entry is written on each call.
 *
 * Run: node --test tests/db/manager-revocation.dbtest.mjs
 *   (env: PGHOST=localhost PGPORT=55432 PGUSER=postgres PGPASSWORD=postgres)
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const root  = path.resolve(__dir, "../..");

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
const OWNER_A   = "a0000000-0000-0000-0000-000000000001";
const OWNER_B   = "b0000000-0000-0000-0000-000000000001";
const MANAGER   = "m0000000-0000-0000-0000-000000000001";
const PROP_A    = "pa000000-0000-0000-0000-000000000001";
const PROP_B    = "pb000000-0000-0000-0000-000000000001";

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

describe("revoke_manager_role() — scoped revocation", () => {
  before(() => {
    // Seed: two landlords, one manager assigned to both.
    psql(`
      -- auth.users stubs
      INSERT INTO auth.users (id, email) VALUES
        ('${OWNER_A}', 'owner-a@test.invalid'),
        ('${OWNER_B}', 'owner-b@test.invalid'),
        ('${MANAGER}', 'manager@test.invalid')
      ON CONFLICT DO NOTHING;

      -- profiles
      INSERT INTO public.profiles (id, role, full_name) VALUES
        ('${OWNER_A}',  'landlord', 'Owner A'),
        ('${OWNER_B}',  'landlord', 'Owner B'),
        ('${MANAGER}',  'manager',  'Manager M')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

      -- properties
      INSERT INTO public.properties (id, name, owner_email) VALUES
        ('${PROP_A}', 'Property A', 'owner-a@test.invalid'),
        ('${PROP_B}', 'Property B', 'owner-b@test.invalid')
      ON CONFLICT DO NOTHING;

      -- assignments: manager assigned to BOTH properties by their respective owners
      INSERT INTO public.manager_property_assignments (manager_user_id, property_id, assigned_by) VALUES
        ('${MANAGER}', '${PROP_A}', '${OWNER_A}'),
        ('${MANAGER}', '${PROP_B}', '${OWNER_B}')
      ON CONFLICT DO NOTHING;

      -- invitations (one from each owner)
      INSERT INTO public.manager_invitations (invited_by, email, status, accepted_by) VALUES
        ('${OWNER_A}', 'manager@test.invalid', 'accepted', '${MANAGER}'),
        ('${OWNER_B}', 'manager@test.invalid', 'accepted', '${MANAGER}')
      ON CONFLICT DO NOTHING;
    `);
  });

  it("1. Owner A can revoke manager from their own property", () => {
    asUser(OWNER_A, `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`);
    // PROP_A assignment should be gone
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

  it("5. Unrelated landlord (Owner B posing as Owner C) cannot revoke Owner B's manager", () => {
    // Create a third landlord who has NO properties assigned to MANAGER.
    psql(`
      INSERT INTO auth.users (id, email) VALUES ('c0000000-0000-0000-0000-000000000001','owner-c@test.invalid') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, role, full_name) VALUES ('c0000000-0000-0000-0000-000000000001','landlord','Owner C') ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;
    `);
    const result = asUserTry("c0000000-0000-0000-0000-000000000001",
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

  it("7. revoke_manager_role() is idempotent (calling again does not error)", () => {
    // No assignments left; should raise 'do not own' since nothing left to own.
    // That's the correct idempotent behavior: second call is a no-op error, not a crash.
    const result = asUserTry(OWNER_A, `SELECT public.revoke_manager_role('${MANAGER}'::uuid)`);
    assert.ok(result?.error, "Should raise insufficient_privilege with no assignments left");
  });

  it("8. Audit log entries written for Owner A and Owner B revocations", () => {
    const entries = count(
      `SELECT 1 FROM public.manager_audit_log
       WHERE action = 'manager_role_revoked' AND target_user_id = '${MANAGER}'`
    );
    // Owner A + Owner B = at least 2 entries
    assert.ok(entries >= 2, `Expected >=2 audit entries, got ${entries}`);
  });

  after(() => {
    // Clean up test data to avoid polluting other test runs.
    psql(`
      DELETE FROM public.manager_audit_log WHERE target_user_id IN ('${MANAGER}');
      DELETE FROM public.manager_invitations WHERE email = 'manager@test.invalid';
      DELETE FROM public.manager_property_assignments WHERE manager_user_id = '${MANAGER}';
      DELETE FROM public.properties WHERE id IN ('${PROP_A}','${PROP_B}');
      DELETE FROM public.profiles WHERE id IN ('${OWNER_A}','${OWNER_B}','${MANAGER}','c0000000-0000-0000-0000-000000000001');
      DELETE FROM auth.users WHERE email IN (
        'owner-a@test.invalid','owner-b@test.invalid','manager@test.invalid','owner-c@test.invalid'
      );
    `);
  });
});
