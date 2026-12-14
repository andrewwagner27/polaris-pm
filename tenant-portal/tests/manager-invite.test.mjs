/**
 * manager-invite.test.mjs
 *
 * Regression tests for the property manager invitation flow:
 *   1. accept-manager-invitation Edge Function — validation, role-safety guard,
 *      email-match, expired/revoked/repeated acceptance.
 *   2. AcceptManagerInvite page — route registration, error message mapping.
 *   3. TeamAccessPanel — Copy invite link URL construction.
 */
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ─────────────────────────────────────────────────────────────────────────────
// 1. Edge Function unit tests (Deno modules stubbed for Node)
// ─────────────────────────────────────────────────────────────────────────────

const fnFile = new URL("../supabase/functions/accept-manager-invitation/index.ts", import.meta.url);
let src = readFileSync(fnFile, "utf8");
src = src
  .replace("user.email!", "user.email")
  .replace('import { createClient } from "https://esm.sh/@supabase/supabase-js@2";', "const { createClient } = globalThis.__supabaseStub;")
  .replace("Deno.serve(async (req) => {", "globalThis.__acceptHandler = async (req) => {")
  .replace(/Deno\.env\.get\("([^"]+)"\)!/g, (_, k) => `globalThis.__env["${k}"]`)
  // Deno.serve's closing `});` → just `};`
  .replace(/\}\s*\)\s*;\s*$/, "};\n");

globalThis.__env = {
  SUPABASE_URL: "https://test.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  SUPABASE_ANON_KEY: "anon-key",
};

// State reset between tests
let invitation, callerUser, existingProfile, profileUpserts, invitationUpdates, auditInserts, tenantRows, tenantError;

globalThis.__supabaseStub = {
  createClient: (_url, key, opts) => {
    // User client (anon key with caller auth)
    if (key === "anon-key") {
      return { auth: { getUser: async () => ({ data: { user: callerUser }, error: callerUser ? null : new Error("not authenticated") }) } };
    }
    // Service-role client
    return {
      from: (table) => {
        let match = null;   // the tenants lookup: [column, value, literal address]
        const q = {
          select: () => q,
          eq: (col, val) => { match = (r) => r[col] === val; return q; },
          ilike: (col, val) => { const want = val.replace(/\\(.)/g, "$1").toLowerCase(); match = (r) => (r[col] || "").toLowerCase() === want; return q; },
          limit: async () => (tenantError ? { data: null, error: tenantError } : { data: tenantRows.filter(match), error: null }),
          maybeSingle: async () => {
            if (table === "manager_invitations") return { data: invitation, error: null };
            if (table === "profiles") return { data: existingProfile, error: null };
            return { data: null, error: null };
          },
          update: (vals) => {
            if (table === "manager_invitations") invitationUpdates.push(vals);
            return { eq: async () => ({ error: null }) };
          },
          upsert: (vals) => {
            if (table === "profiles") profileUpserts.push(vals);
            return Promise.resolve({ error: null });
          },
          insert: (vals) => {
            if (table === "manager_audit_log") auditInserts.push(vals);
            return Promise.resolve({ error: null });
          },
        };
        return q;
      },
    };
  },
};

await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
const handler = globalThis.__acceptHandler;

function post(body, authHeader = "Bearer test-jwt") {
  return handler(new Request("https://x.supabase.co/functions/v1/accept-manager-invitation", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: authHeader },
    body: JSON.stringify(body),
  }));
}

const FUTURE = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
const PAST   = new Date(Date.now() - 86400 * 1000).toISOString();

beforeEach(() => {
  invitation = { id: "inv-1", email: "manager@example.com", status: "pending", expires_at: FUTURE };
  callerUser = { id: "user-1", email: "manager@example.com" };
  existingProfile = null;
  tenantRows = [];
  tenantError = null;
  profileUpserts = [];
  invitationUpdates = [];
  auditInserts = [];
});

describe("accept-manager-invitation Edge Function", () => {
  test("OPTIONS preflight returns 200 ok", async () => {
    const r = await handler(new Request("https://x.supabase.co/functions/v1/accept-manager-invitation", { method: "OPTIONS" }));
    assert.equal(r.status, 200);
  });

  test("missing token → 400", async () => {
    const r = await post({});
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /token required/i);
  });

  test("unauthenticated caller → 401", async () => {
    callerUser = null;
    const r = await post({ token: "abc" });
    assert.equal(r.status, 401);
  });

  test("invitation not found → 404", async () => {
    invitation = null;
    const r = await post({ token: "bad-token" });
    assert.equal(r.status, 404);
  });

  test("revoked invitation → 409", async () => {
    invitation = { ...invitation, status: "revoked" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /revoked/i);
  });

  test("already accepted invitation → 409", async () => {
    invitation = { ...invitation, status: "accepted" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 409);
  });

  test("expired invitation → 410, marks row expired", async () => {
    invitation = { ...invitation, expires_at: PAST };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 410);
    assert.equal(invitationUpdates.length, 1);
    assert.equal(invitationUpdates[0].status, "expired");
  });

  test("wrong email → 403, no profile upsert", async () => {
    callerUser = { id: "user-2", email: "other@example.com" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 403);
    assert.match((await r.json()).error, /different email/i);
    assert.equal(profileUpserts.length, 0);
  });

  test("ROLE-SAFETY: landlord account cannot be downgraded to manager → 409", async () => {
    existingProfile = { role: "landlord" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /landlord/i);
    assert.equal(profileUpserts.length, 0, "no profile upsert");
  });

  test("ROLE-SAFETY: a real tenant (linked login, e-mail or invite e-mail on file) cannot become a manager → 409", async () => {
    for (const row of [{ user_id: "user-1" }, { email: "Manager@Example.com" }, { invite_email: "manager@example.com" }]) {
      existingProfile = { role: "tenant" };
      tenantRows = [row];
      const r = await post({ token: "tok" });
      assert.equal(r.status, 409);
      assert.match((await r.json()).error, /tenant/i);
      assert.equal(profileUpserts.length, 0, "no profile upsert");
      assert.equal(invitationUpdates.length, 0, "invitation stays pending");
    }
  });

  test("REGRESSION: a new login (default role 'tenant', no tenant record) can accept, and so can a revoked manager", async () => {
    existingProfile = { role: "tenant" };
    tenantRows = [{ user_id: "someone-else", email: "other@example.com" }];
    const r = await post({ token: "tok" });
    assert.equal(r.status, 200);
    assert.deepEqual(profileUpserts, [{ id: "user-1", role: "manager" }]);
    assert.equal(invitationUpdates[0].status, "accepted");
  });

  test("if tenant records can't be checked, nothing is granted → 500", async () => {
    existingProfile = { role: "tenant" };
    tenantError = new Error("db down");
    const r = await post({ token: "tok" });
    assert.equal(r.status, 500);
    assert.equal(profileUpserts.length, 0);
  });

  test("ROLE-SAFETY: existing manager account is allowed through", async () => {
    existingProfile = { role: "manager" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 200);
    assert.ok((await r.json()).success);
  });

  test("happy path: null profile → sets manager role, marks accepted, inserts audit log", async () => {
    existingProfile = null;
    const r = await post({ token: "tok" });
    assert.equal(r.status, 200);
    assert.ok((await r.json()).success);
    // Profile upserted with manager role
    assert.equal(profileUpserts.length, 1);
    assert.equal(profileUpserts[0].role, "manager");
    // Invitation marked accepted
    assert.equal(invitationUpdates.length, 1);
    assert.equal(invitationUpdates[0].status, "accepted");
    assert.ok(invitationUpdates[0].accepted_at);
    assert.equal(invitationUpdates[0].accepted_by, "user-1");
    // Audit log inserted
    assert.equal(auditInserts.length, 1);
    assert.equal(auditInserts[0].action, "invitation_accepted");
  });

  test("email match is case-insensitive", async () => {
    callerUser = { id: "user-1", email: "Manager@EXAMPLE.COM" };
    invitation = { ...invitation, email: "manager@example.com" };
    const r = await post({ token: "tok" });
    assert.equal(r.status, 200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. AcceptManagerInvite page — static checks (no DOM needed)
// ─────────────────────────────────────────────────────────────────────────────
describe("AcceptManagerInvite page", () => {
  const pageSrc = readFileSync(new URL("../src/AcceptManagerInvite.jsx", import.meta.url), "utf8");

  test("calls VITE_SUPABASE_URL/functions/v1/accept-manager-invitation", () => {
    assert.match(pageSrc, /accept-manager-invitation/);
    assert.match(pageSrc, /VITE_SUPABASE_URL/);
  });

  test("friendly error messages cover all Edge Function rejection codes", () => {
    assert.match(pageSrc, /expired/);
    assert.match(pageSrc, /revoked/);
    assert.match(pageSrc, /already been accepted/);
    assert.match(pageSrc, /different email/);
    assert.match(pageSrc, /not found/);
  });

  test("navigates to /manager on success", () => {
    assert.match(pageSrc, /navigate\("\/manager"/);
  });

  test("handles no-token case", () => {
    assert.match(pageSrc, /No invitation token/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. App.jsx — /accept-invite route is registered as a public route
// ─────────────────────────────────────────────────────────────────────────────
describe("App.jsx routing", () => {
  const appSrc = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");

  test("/accept-invite is a public route (not inside a ProtectedRoute wrapper)", () => {
    assert.match(appSrc, /path="\/accept-invite"/);
    // Check it appears in the routes section, before the Route elements that use ProtectedManagerRoute/ProtectedLandlordRoute
    const routesStart = appSrc.indexOf("<Routes>");
    assert.ok(routesStart > -1, "<Routes> exists");
    const routesSection = appSrc.slice(routesStart);
    const acceptIdx   = routesSection.indexOf('"/accept-invite"');
    const managerGuardIdx  = routesSection.indexOf("<ProtectedManagerRoute");
    const landlordGuardIdx = routesSection.indexOf("<ProtectedLandlordRoute");
    assert.ok(acceptIdx > -1, "/accept-invite route found in <Routes>");
    assert.ok(acceptIdx < managerGuardIdx,  "/accept-invite declared before <ProtectedManagerRoute");
    assert.ok(acceptIdx < landlordGuardIdx, "/accept-invite declared before <ProtectedLandlordRoute");
  });

  test("AcceptManagerInvite is imported", () => {
    assert.match(appSrc, /import AcceptManagerInvite/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. TeamAccessPanel — Copy invite link reads token column and builds correct URL
// ─────────────────────────────────────────────────────────────────────────────
describe("TeamAccessPanel invite link", () => {
  const settingsSrc = readFileSync(new URL("../src/LandlordSettings.jsx", import.meta.url), "utf8");

  test("token column is included in the invitations select query", () => {
    assert.match(settingsSrc, /manager_invitations.*select.*token/s);
  });

  test("Copy link builds /accept-invite?token= URL", () => {
    assert.match(settingsSrc, /\/accept-invite\?token=\$\{inv\.token\}/);
  });

  test("Copy link uses window.location.origin (no hardcoded domain)", () => {
    assert.match(settingsSrc, /window\.location\.origin/);
  });

  test("clipboard.writeText is called, not a server round-trip", () => {
    assert.match(settingsSrc, /navigator\.clipboard\.writeText/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. LandlordSettings — OwnerApprovalsPanel resolution actions
// ─────────────────────────────────────────────────────────────────────────────
describe("OwnerApprovalsPanel", () => {
  const settingsSrc = readFileSync(new URL("../src/LandlordSettings.jsx", import.meta.url), "utf8");

  test("panel is rendered inside the team section", () => {
    assert.match(settingsSrc, /OwnerApprovalsPanel/);
    // Both appear in the team section block
    const teamBlock = settingsSrc.slice(settingsSrc.indexOf('activeSection === "team"'));
    assert.match(teamBlock, /TeamAccessPanel/);
    assert.match(teamBlock, /OwnerApprovalsPanel/);
  });

  test("all four decision values are present: approved, declined, info_requested, resolved", () => {
    assert.match(settingsSrc, /"approved"/);
    assert.match(settingsSrc, /"declined"/);
    assert.match(settingsSrc, /"info_requested"/);
    assert.match(settingsSrc, /"resolved"/);
  });

  test("writes resolution_note and resolved_at to manager_approval_requests", () => {
    assert.match(settingsSrc, /resolution_note/);
    assert.match(settingsSrc, /resolved_at/);
  });

  test("inserts into manager_audit_log on resolution", () => {
    assert.match(settingsSrc, /manager_audit_log/);
    assert.match(settingsSrc, /approval_/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. ProtectedManagerRoute — role check
// ─────────────────────────────────────────────────────────────────────────────
describe("ProtectedManagerRoute", () => {
  const routeSrc = readFileSync(new URL("../src/ProtectedManagerRoute.jsx", import.meta.url), "utf8");

  test("checks for manager role", () => {
    assert.match(routeSrc, /manager/);
  });

  test("redirects non-managers away from /manager routes", () => {
    assert.match(routeSrc, /Navigate/);
  });
});
