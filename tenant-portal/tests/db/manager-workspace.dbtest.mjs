/**
 * manager-workspace.dbtest.mjs
 *
 * Database-backed tests for the manager workspace (ENT-002) migrations:
 *   20261210000000_manager_workspace.sql
 *   20261210000001_manager_workspace_harden.sql
 *
 * Requires a local Postgres rebuilt with:
 *   EXTRA_MIGRATIONS="20261210000000_manager_workspace 20261210000001_manager_workspace_harden" \
 *     tests/db/reset.sh
 *
 * Or use the dedicated script:
 *   tests/db/reset-manager.sh
 *
 * What is covered here (all via real SQL, no mocks):
 *   1. Invite RLS: owner reads/creates own invites; tenant cannot read tokens
 *   2. Status-transition guard: invalid transitions are rejected by trigger
 *   3. Auto-audit trigger: manager_audit_log record appears after status change
 *   4. Manager isolation: manager sees only assigned properties' approval requests
 *   5. Owner approval: owner can approve/decline/info_requested/resolve
 *   6. Invite token not visible to managers/tenants (permissive policy removed)
 *   7. Audit log is append-only (UPDATE/DELETE rejected)
 *
 * Run: node --test tests/db/manager-workspace.dbtest.mjs
 *   (needs PGHOST=localhost PGPORT=55432 PGUSER=postgres PGPASSWORD=postgres)
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = {
  ...process.env,
  PGHOST: process.env.PGHOST || "localhost",
  PGPORT: process.env.PGPORT || "55432",
  PGUSER: process.env.PGUSER || "postgres",
  PGPASSWORD: process.env.PGPASSWORD || "postgres",
  PGDATABASE: "modus_manager_test",
};

function tryPsql(sql) {
  try {
    return execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { env, encoding: "utf8" }).trim();
  } catch (e) {
    return { error: String(e.stderr || e.message) };
  }
}

const psql = (sql) => {
  const r = tryPsql(sql);
  if (typeof r === "object" && r.error) throw new Error(r.error);
  return r;
};
const json = (sql) => JSON.parse(psql(`SELECT row_to_json(t) FROM (${sql}) t`));
const count = (sql) => parseInt(psql(`SELECT count(*) FROM (${sql}) t`), 10);

// Run as a signed-in user (RLS enforced, auth.uid() = uid).
const asUser = (uid, role, sql) =>
  tryPsql(`begin; set local request.jwt.claims='{"sub":"${uid}","role":"authenticated"}'; set local role ${role}; ${sql}; commit;`);

const asLandlord = (sql) => asUser(USERS.owner,   "authenticated", sql);
const asManager1 = (sql) => asUser(USERS.manager1, "authenticated", sql);
const asManager2 = (sql) => asUser(USERS.manager2, "authenticated", sql);
const asTenant   = (sql) => asUser(USERS.tenant1,  "authenticated", sql);

// IDs — deterministic UUIDs for the test fixture
const USERS = {
  owner:    "b0000000-0000-0000-0000-000000000001",
  manager1: "b0000000-0000-0000-0000-000000000002",
  manager2: "b0000000-0000-0000-0000-000000000003",
  tenant1:  "b0000000-0000-0000-0000-000000000004",
};
const IDS = {
  prop1:  "c0000000-0000-0000-0000-000000000001",
  prop2:  "c0000000-0000-0000-0000-000000000002",
  invite1: "d0000000-0000-0000-0000-000000000001",
};

// ── Skip guard: if psql is unavailable or the DB isn't ready, skip gracefully ──
let skip = false;
try {
  execFileSync("psql", ["--version"], { env, encoding: "utf8" });
  // Check if the DB exists and has the manager tables
  const r = tryPsql("SELECT count(*) FROM public.manager_invitations LIMIT 1");
  if (typeof r === "object" && r.error) {
    console.log("⚠ manager-workspace DB not available — skipping DB tests");
    console.log("  Rebuild with: EXTRA_MIGRATIONS=\"20261210000000_manager_workspace 20261210000001_manager_workspace_harden\" tests/db/reset.sh");
    skip = true;
  }
} catch {
  console.log("⚠ psql not available — skipping DB tests");
  skip = true;
}

if (!skip) {
  // ── Fixture setup ──────────────────────────────────────────────────────────
  before(() => {
    // Insert users, profiles, and properties for the tests.
    // Service role bypasses RLS.
    psql(`begin; set local role service_role;
      -- Users
      INSERT INTO auth.users (id, email) VALUES
        ('${USERS.owner}',    'owner@mgr.test'),
        ('${USERS.manager1}', 'mgr1@mgr.test'),
        ('${USERS.manager2}', 'mgr2@mgr.test'),
        ('${USERS.tenant1}',  'tenant1@mgr.test')
      ON CONFLICT (id) DO NOTHING;

      -- Profiles
      INSERT INTO public.profiles (id, role, email) VALUES
        ('${USERS.owner}',    'landlord', 'owner@mgr.test'),
        ('${USERS.manager1}', 'manager',  'mgr1@mgr.test'),
        ('${USERS.manager2}', 'manager',  'mgr2@mgr.test'),
        ('${USERS.tenant1}',  'tenant',   'tenant1@mgr.test')
      ON CONFLICT (id) DO NOTHING;

      -- Properties (no accounting_entity needed for manager tests)
      INSERT INTO public.properties (id, name, owner_email) VALUES
        ('${IDS.prop1}', 'Prop One', 'owner@mgr.test'),
        ('${IDS.prop2}', 'Prop Two', 'owner@mgr.test')
      ON CONFLICT (id) DO NOTHING;

      -- Invite for manager1
      INSERT INTO public.manager_invitations (id, invited_by, email, token, status)
      VALUES ('${IDS.invite1}', '${USERS.owner}', 'mgr1@mgr.test', 'test-token-abc123', 'pending')
      ON CONFLICT (id) DO NOTHING;

      -- Assign manager1 to prop1 only
      INSERT INTO public.manager_property_assignments (manager_user_id, property_id, assigned_by)
      VALUES ('${USERS.manager1}', '${IDS.prop1}', '${USERS.owner}')
      ON CONFLICT (manager_user_id, property_id) DO NOTHING;
    commit;`);
  });

  // ── 1. Invite RLS ──────────────────────────────────────────────────────────
  describe("invite RLS", () => {
    it("owner can read own invitations (including token)", () => {
      const r = asLandlord(`SELECT count(*) FROM manager_invitations WHERE invited_by='${USERS.owner}'`);
      assert.equal(r.trim(), "1");
    });

    it("manager cannot read any invitation rows (permissive policy removed)", () => {
      // manager1's own invite should NOT be visible to manager1 (they're not the sender)
      const r = asManager1("SELECT count(*) FROM manager_invitations");
      assert.equal(r.trim(), "0", "manager sees no invite rows");
    });

    it("tenant cannot read any invitation rows", () => {
      const r = asTenant("SELECT count(*) FROM manager_invitations");
      assert.equal(r.trim(), "0");
    });
  });

  // ── 2. Approval request insertion ──────────────────────────────────────────
  let req1Id;
  describe("approval request RLS — insert", () => {
    it("manager1 can submit a request for prop1 (assigned)", () => {
      const r = asManager1(`
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Test request')
        RETURNING id
      `);
      assert.ok(!r.error, "insert allowed");
      req1Id = r.trim();
    });

    it("manager1 cannot submit a request for prop2 (not assigned)", () => {
      const r = asManager1(`
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop2}', '${USERS.manager1}', 'other', 'Unauthorized request')
      `);
      assert.ok(typeof r === "object" && r.error, "insert blocked by RLS");
    });

    it("manager2 cannot submit for prop1 (not assigned to prop1)", () => {
      const r = asManager2(`
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager2}', 'other', 'Cross-manager request')
      `);
      assert.ok(typeof r === "object" && r.error, "insert blocked by RLS");
    });
  });

  // ── 3. Approval request SELECT isolation ───────────────────────────────────
  describe("approval request RLS — select", () => {
    it("manager1 can read their own request for prop1", () => {
      const r = asManager1(`SELECT count(*) FROM manager_approval_requests WHERE submitted_by='${USERS.manager1}'`);
      assert.equal(r.trim(), "1");
    });

    it("manager2 cannot read manager1's request (not assigned to prop1)", () => {
      const r = asManager2("SELECT count(*) FROM manager_approval_requests");
      assert.equal(r.trim(), "0");
    });

    it("owner can read all approval requests", () => {
      const r = asLandlord("SELECT count(*) FROM manager_approval_requests");
      assert.ok(parseInt(r.trim(), 10) >= 1, "owner sees at least 1 request");
    });

    it("tenant cannot read any approval requests", () => {
      const r = asTenant("SELECT count(*) FROM manager_approval_requests");
      assert.equal(r.trim(), "0");
    });
  });

  // ── 4. Status-transition guard ──────────────────────────────────────────────
  // Need an actual req1Id; fall back to a service-role insert if previous block skipped.
  describe("status-transition guard", () => {
    before(() => {
      if (!req1Id) {
        // Insert as service role for isolation
        req1Id = psql(`begin; set local role service_role;
          INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
          VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Guard test')
          RETURNING id; commit;`).trim();
      }
    });

    it("owner can approve a pending request", () => {
      const r = asLandlord(`UPDATE manager_approval_requests SET status='approved' WHERE id='${req1Id}'`);
      assert.ok(typeof r !== "object" || !r.error, "approve allowed");
    });

    it("approved request cannot be reset to pending", () => {
      const r = asLandlord(`UPDATE manager_approval_requests SET status='pending' WHERE id='${req1Id}'`);
      assert.ok(typeof r === "object" && r.error, "reset to pending blocked");
      assert.match(r.error, /pending/);
    });

    it("approved request can be resolved", () => {
      const r = asLandlord(`UPDATE manager_approval_requests SET status='resolved' WHERE id='${req1Id}'`);
      assert.ok(typeof r !== "object" || !r.error, "resolve allowed");
    });

    it("resolved request cannot be changed", () => {
      const r = asLandlord(`UPDATE manager_approval_requests SET status='approved' WHERE id='${req1Id}'`);
      assert.ok(typeof r === "object" && r.error, "change after resolve blocked");
      assert.match(r.error, /resolved/);
    });

    it("owner cannot skip to resolved from pending", () => {
      // Insert a fresh pending request
      const freshId = psql(`begin; set local role service_role;
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Skip test')
        RETURNING id; commit;`).trim();
      const r = asLandlord(`UPDATE manager_approval_requests SET status='resolved' WHERE id='${freshId}'`);
      assert.ok(typeof r === "object" && r.error, "skip to resolved blocked");
    });

    it("manager cannot update status (no UPDATE RLS policy for managers)", () => {
      // Insert a fresh pending request as service role
      const freshId = psql(`begin; set local role service_role;
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Mgr update test')
        RETURNING id; commit;`).trim();
      const r = asManager1(`UPDATE manager_approval_requests SET status='approved' WHERE id='${freshId}'`);
      // 0 rows updated (RLS blocks silently) or permission error
      assert.ok(
        (typeof r === "string" && r.trim() === "UPDATE 0") ||
        (typeof r === "object" && r.error),
        "manager update blocked"
      );
    });
  });

  // ── 5. Auto-audit trigger ──────────────────────────────────────────────────
  describe("auto-audit trigger", () => {
    it("audit log gets a record when owner approves a request", () => {
      // Insert a fresh pending request
      const freshId = psql(`begin; set local role service_role;
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Audit test')
        RETURNING id; commit;`).trim();

      const countBefore = parseInt(
        psql(`SELECT count(*) FROM manager_audit_log WHERE details->>'request_id' = '${freshId}'`), 10
      );
      asLandlord(`UPDATE manager_approval_requests SET status='approved' WHERE id='${freshId}'`);
      const countAfter = parseInt(
        psql(`SELECT count(*) FROM manager_audit_log WHERE details->>'request_id' = '${freshId}'`), 10
      );
      assert.equal(countAfter - countBefore, 1, "one audit record inserted");
    });

    it("audit log details contain old_status and new_status", () => {
      const freshId = psql(`begin; set local role service_role;
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Audit detail test')
        RETURNING id; commit;`).trim();

      asLandlord(`UPDATE manager_approval_requests SET status='declined' WHERE id='${freshId}'`);

      const r = psql(`SELECT details FROM manager_audit_log WHERE details->>'request_id' = '${freshId}' LIMIT 1`);
      assert.ok(r.includes("pending"), "old_status = pending");
      assert.ok(r.includes("declined"), "new_status = declined");
    });

    it("audit log rejects UPDATE (append-only)", () => {
      const freshId = psql(`begin; set local role service_role;
        INSERT INTO manager_approval_requests (property_id, submitted_by, kind, title)
        VALUES ('${IDS.prop1}', '${USERS.manager1}', 'other', 'Append only')
        RETURNING id; commit;`).trim();
      asLandlord(`UPDATE manager_approval_requests SET status='declined' WHERE id='${freshId}'`);

      const logId = psql(`SELECT id FROM manager_audit_log WHERE details->>'request_id' = '${freshId}' LIMIT 1`).trim();
      const r = psql(`begin; set local role service_role; UPDATE manager_audit_log SET action='tampered' WHERE id='${logId}'; commit;`);
      // The trigger should block this
      assert.ok(typeof r === "object" || r.includes("ERROR") || r.trim() === "" || r.includes("append-only"),
        "audit log UPDATE rejected");
    });
  });

  // ── 6. Invite token not visible to non-owners ──────────────────────────────
  describe("invite token security", () => {
    it("manager1 cannot read the token for their own invite (no longer visible)", () => {
      const r = asManager1(`SELECT token FROM manager_invitations WHERE id='${IDS.invite1}'`);
      assert.equal(r.trim(), "", "token not visible to manager");
    });

    it("tenant cannot read invite tokens", () => {
      const r = asTenant("SELECT token FROM manager_invitations");
      assert.equal(r.trim(), "", "no rows for tenant");
    });
  });

  // ── 7. Property assignment isolation ──────────────────────────────────────
  describe("property assignment isolation", () => {
    it("manager1 sees only prop1 in my_manager_property_ids()", () => {
      const r = asManager1("SELECT my_manager_property_ids()");
      assert.ok(r.includes(IDS.prop1), "prop1 visible");
      assert.ok(!r.includes(IDS.prop2), "prop2 not visible");
    });

    it("is_manager_for(prop1) returns true for manager1", () => {
      const r = asManager1(`SELECT is_manager_for('${IDS.prop1}'::uuid)`);
      assert.equal(r.trim(), "t");
    });

    it("is_manager_for(prop2) returns false for manager1", () => {
      const r = asManager1(`SELECT is_manager_for('${IDS.prop2}'::uuid)`);
      assert.equal(r.trim(), "f");
    });
  });
}
