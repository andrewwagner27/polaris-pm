// Database-backed test: fetchLeaseContext's lease_tenants → leases embed against the REAL leases table
// created by 20261201000000_lease_financial_boundary (id, unit_id, start_date, end_date, created_at — no status).
//
// The supabase client is replaced by a thin adapter that turns the exact select string fetchLeaseContext sends
// ("tenant_id, lease_id, leases(<cols>)") into the equivalent SQL join and runs it as the signed-in landlord
// (RLS applies). A column that doesn't exist raises 42703 in Postgres just as it makes PostgREST reject the
// request, and the adapter returns it as { error }, like supabase-js.
//
// Uses its own database (modus_test_lease) so it can run in parallel with lease-payments.dbtest.mjs.
// Run: npm run test:db   (needs Postgres on localhost:55432 — see tests/db/README.md)
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { fetchLeaseContext } from "../../src/lib/tenantFinancials.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DB = "modus_test_lease";
const env = { ...process.env, PGHOST: process.env.PGHOST || "localhost", PGPORT: process.env.PGPORT || "55432",
  PGUSER: process.env.PGUSER || "postgres", PGPASSWORD: process.env.PGPASSWORD || "postgres", PGDATABASE: DB };

const T = { alisia: "00000000-0000-0000-0000-0000000001a1", jaida: "00000000-0000-0000-0000-0000000001a2", solo: "00000000-0000-0000-0000-0000000001a3" };
const LANDLORD = "00000000-0000-0000-0000-00000000aa01";
const LEASE = "00000000-0000-0000-0000-0000000002a0";
const OLD_LEASE = "00000000-0000-0000-0000-0000000002b0";
const NEXT_LEASE = "00000000-0000-0000-0000-0000000002c0";
const UNIT12 = "00000000-0000-0000-0000-000000000012";

const psql = (sql) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// Minimal stand-in for client.from("lease_tenants").select("tenant_id, lease_id, leases(a, b, c)").
function sqlClient(uid) {
  return {
    from(table) {
      return {
        async select(cols) {
          const m = /^\s*tenant_id\s*,\s*lease_id\s*,\s*leases\(([^)]*)\)\s*$/.exec(cols);
          if (table !== "lease_tenants" || !m) return { data: null, error: { message: `adapter cannot translate ${table}: ${cols}` } };
          const leaseCols = m[1].split(",").map((c) => c.trim());
          if (!leaseCols.every((c) => /^[a-z_]+$/.test(c))) return { data: null, error: { message: "bad column" } };
          const obj = leaseCols.map((c) => `'${c}', l.${c}`).join(", ");
          const sql = `begin; set local request.jwt.claims='{"sub":"${uid}","role":"authenticated"}'; set local role authenticated;
            select coalesce(json_agg(json_build_object('tenant_id', lt.tenant_id, 'lease_id', lt.lease_id, 'leases', case when l.id is null then null else json_build_object(${obj}) end)), '[]')
              from lease_tenants lt left join leases l on l.id = lt.lease_id; commit;`;
          // A leases row hidden by RLS embeds as null, as PostgREST does for a to-one relation.
          try {
            const out = psql(sql).split("\n").filter((l) => !/^(BEGIN|SET|COMMIT)$/.test(l)).join("");
            return { data: JSON.parse(out), error: null };
          } catch (e) {
            const msg = String(e.stderr || e.message);
            return { data: null, error: { code: /does not exist/.test(msg) ? "42703" : "XX000", message: msg.trim() } };
          }
        },
      };
    },
  };
}

function reset() {
  execFileSync(path.join(root, "tests/db/reset.sh"), { env, stdio: "pipe" });
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", path.join(root, "tests/db/fixture.sql")], { env, stdio: "pipe" });
}

let available = true;
try { execFileSync("psql", ["-X", "-At", "-d", "postgres", "-c", "select 1"], { env: { ...env, PGDATABASE: "postgres" }, stdio: "pipe" }); }
catch { available = false; }

describe("fetchLeaseContext against the real leases schema", { skip: !available && "no local Postgres on PGHOST:PGPORT" }, () => {
  before(reset);

  it("production leases table has no status column; every column fetchLeaseContext embeds exists", async () => {
    const cols = psql(`select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns
                        where table_schema = 'public' and table_name = 'leases'`).split(",");
    assert.ok(!cols.includes("status"), "leases.status must not exist (unapplied 0001 migration only)");
    let sent = null;
    const spy = { from: (t) => ({ select: (c) => { sent = c; return sqlClient(LANDLORD).from(t).select(c); } }) };
    const ctx = await fetchLeaseContext(spy);
    const embedded = /leases\(([^)]*)\)/.exec(sent)[1].split(",").map((c) => c.trim());
    for (const c of embedded) assert.ok(cols.includes(c), `leases.${c} exists`);
    assert.equal(ctx.mode, "ok");
  });

  it("the old status embed is rejected by the real schema (the original silent failure)", async () => {
    const r = await sqlClient(LANDLORD).from("lease_tenants").select("tenant_id, lease_id, leases(id, status, start_date)");
    assert.ok(r.error, "selecting leases.status errors");
    assert.equal(r.error.code, "42703");
  });

  it("landlord sees the shared Unit 12 lease: both tenants mapped, one secondary co-tenant; solo has none", async () => {
    const ctx = await fetchLeaseContext(sqlClient(LANDLORD), { today: "2026-12-07" });
    assert.equal(ctx.mode, "ok");
    assert.equal(ctx.leaseByTenant.get(T.alisia), LEASE);
    assert.equal(ctx.leaseByTenant.get(T.jaida), LEASE);
    assert.equal(ctx.leaseByTenant.has(T.solo), false);
    assert.equal(ctx.coTenantIds.size, 1);
  });

  it("ranks real date columns: current lease beats an ended one and a newer upcoming one", async () => {
    psql(`insert into leases (id, unit_id, start_date, end_date) values
            ('${OLD_LEASE}', '${UNIT12}', '2025-11-01', '2026-10-31'),
            ('${NEXT_LEASE}', '${UNIT12}', '2027-11-01', null);
          insert into lease_tenants (lease_id, tenant_id) values ('${OLD_LEASE}', '${T.alisia}'), ('${NEXT_LEASE}', '${T.alisia}')`);
    const now = await fetchLeaseContext(sqlClient(LANDLORD), { today: "2026-12-07" });
    assert.equal(now.leaseByTenant.get(T.alisia), LEASE, "current lease (2026-11-01, open-ended)");
    const before = await fetchLeaseContext(sqlClient(LANDLORD), { today: "2026-10-15" });
    assert.equal(before.leaseByTenant.get(T.alisia), OLD_LEASE, "before 2026-11-01 the ended-later lease was current");
  });

  it("a tenant (own lease_tenants row, leases hidden by RLS) → 'ok' and no mapping, not an error", async () => {
    const r = await sqlClient("00000000-0000-0000-0000-0000000000a1").from("lease_tenants").select("tenant_id, lease_id, leases(id, start_date, end_date)");
    assert.ok(r.data.length >= 1 && r.data.every((x) => x.leases === null), "own membership rows visible, lease rows not");
    const ctx = await fetchLeaseContext(sqlClient("00000000-0000-0000-0000-0000000000a1"));
    assert.equal(ctx.mode, "ok");
    assert.equal(ctx.leaseByTenant.size, 0);
  });
});
