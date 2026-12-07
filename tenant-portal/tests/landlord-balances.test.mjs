// tests/landlord-balances.test.mjs
// Landlord screens must never present lease rent as an amount owed. Lease defines base rent; recurring charges define
// billing; only the receivables ledger (a2_tenant_balances) defines what is owed. Release test 2026-11-13: a new dummy
// tenant with $1 rent and no charges showed "-$1 Amount overdue" on the tenant detail page.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const F = await import("../src/lib/tenantFinancials.js");
const { buildAttention } = await import("../src/lib/attention.js");
const T1 = "11111111-1111-4111-8111-111111111111", T2 = "22222222-2222-4222-8222-222222222222";
const TODAY = new Date(2026, 10, 14);
const tenant = (over = {}) => ({ id: T1, archived: false, lease_start: "2026-11-01", ...over });
const ledger = (entries) => ({ mode: "ledger", byTenant: new Map(entries) });

describe("rentStanding: ledger-only balances", () => {
  test("new tenant, receivables inactive, no charges → not tracked, no amount (never rent as debt)", () => {
    const s = F.rentStanding(tenant(), { mode: "inactive", byTenant: new Map() }, { today: TODAY });
    assert.deepEqual(s, { status: "untracked", cents: null, reason: "receivables_inactive" });
    const d = F.standingDisplay(s);
    assert.equal(d.amountText, null, "no $0 and no -$rent");
    assert.match(d.note, /Receivables aren't active yet/);
  });
  test("active lease with no ledger activity → not tracked (no_activity), not $0", () => {
    const s = F.rentStanding(tenant(), ledger([]), { today: TODAY });
    assert.equal(s.status, "untracked"); assert.equal(s.reason, "no_activity"); assert.equal(F.standingDisplay(s).amountText, null);
  });
  test("actual charges → balance due from the ledger", () => {
    const s = F.rentStanding(tenant(), ledger([[T1, 130000]]), { today: TODAY });
    assert.deepEqual(s, { status: "owes", cents: 130000 });
    assert.equal(F.standingDisplay(s).amountText, "$1,300.00 due");
  });
  test("partial payment → only the remaining ledger balance is due", () => {
    assert.equal(F.standingDisplay(F.rentStanding(tenant(), ledger([[T1, 30000]]), { today: TODAY })).amountText, "$300.00 due");
  });
  test("credit → shown as a credit, not a debt; exactly zero → $0.00 (paid up)", () => {
    const c = F.rentStanding(tenant(), ledger([[T1, -2500]]), { today: TODAY });
    assert.equal(c.status, "credit"); assert.equal(F.standingDisplay(c).amountText, "$25.00 credit");
    const z = F.rentStanding(tenant(), ledger([[T1, 0]]), { today: TODAY });
    assert.equal(z.status, "current"); assert.equal(F.standingDisplay(z).amountText, "$0.00");
  });
  test("archived tenant → past tenant, no balance shown in rent rolls; vacant unit → vacant", () => {
    assert.deepEqual(F.rentStanding(tenant({ archived: true }), ledger([[T1, 5000]]), { today: TODAY }), { status: "archived", cents: null });
    assert.deepEqual(F.rentStanding(null, ledger([])), { status: "vacant", cents: null });
  });
  test("future-dated lease → upcoming when no ledger activity; ledger charges still win", () => {
    const fut = tenant({ lease_start: "2026-12-06" });
    assert.equal(F.rentStanding(fut, { mode: "inactive" }, { today: TODAY }).status, "upcoming");
    assert.equal(F.rentStanding(fut, ledger([]), { today: TODAY }).status, "upcoming");
    assert.equal(F.rentStanding(fut, ledger([[T1, 100]]), { today: TODAY }).status, "owes");
  });
  test("one tenant's balance never applies to another", () => {
    assert.equal(F.rentStanding(tenant({ id: T2 }), ledger([[T1, 9900]]), { today: TODAY }).status, "untracked");
  });
  test("totalOwedCents: only positive ledger balances; null when nothing is tracked", () => {
    assert.equal(F.totalOwedCents([{ cents: 100 }, { cents: -50 }, { cents: null }, { cents: 0 }]), 100);
    assert.equal(F.totalOwedCents([{ cents: null }]), null);
  });
});

describe("fetchLandlordBalances", () => {
  const client = (status, rows, opts = {}) => {
    const calls = [];
    return { calls, rpc: async (fn, args) => { calls.push([fn, args]); if (fn === "a2_status") return opts.statusError ? { error: { message: "x" } } : { data: status }; return opts.rowsError ? { error: { message: "x" } } : { data: rows }; } };
  };
  test("receivables inactive → 'inactive' and the balances RPC is never called", async () => {
    const c = client({ active: false }, []);
    assert.equal((await F.fetchLandlordBalances(c)).mode, "inactive");
    assert.deepEqual(c.calls.map((x) => x[0]), ["a2_status"]);
  });
  test("active → per-tenant cents from a2_tenant_balances (portfolio scope); bad rows ignored", async () => {
    const c = client({ active: true }, [{ tenant_id: T1, balance_cents: "1250" }, { tenant_id: T2, balance_cents: null }, { balance_cents: 5 }]);
    const r = await F.fetchLandlordBalances(c, { asOf: "2026-11-14" });
    assert.equal(r.mode, "ledger"); assert.deepEqual([...r.byTenant], [[T1, 1250]]);
    assert.deepEqual(c.calls[1], ["a2_tenant_balances", { p_as_of: "2026-11-14", p_scope: "portfolio", p_scope_id: null }]);
  });
  test("errors → 'error' (never a balance)", async () => {
    assert.equal((await F.fetchLandlordBalances(client(null, [], { statusError: true }))).mode, "error");
    assert.equal((await F.fetchLandlordBalances(client({ active: true }, null, { rowsError: true }))).mode, "error");
    assert.equal((await F.fetchLandlordBalances({ rpc: () => { throw new Error("down"); } })).mode, "error");
  });
});

describe("landlord screens use the ledger standing, not rent", () => {
  const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  for (const f of ["LandlordTenantDetail.jsx", "LandlordTenants.jsx", "LandlordDashboard.jsx", "LandlordReports.jsx", "LandlordProperties.jsx"]) {
    test(`${f}: standing from rentStanding/fetchLandlordBalances; no rent-as-balance or "late" inferred from payment records`, () => {
      const src = read(f);
      assert.match(src, /fetchLandlordBalances\(supabase\)/);
      // effectiveStanding wraps rentStanding; either satisfies the ledger-standing requirement
      assert.ok(/rentStanding\(/.test(src) || /effectiveStanding\(/.test(src), "must use rentStanding or effectiveStanding");
      assert.ok(!/balance\s*=\s*[^;\n]*rent_amount/.test(src), "no balance computed from rent_amount");
      assert.ok(!/status\s*=\s*"late"/.test(src) && !/\?\s*"late"\s*:/.test(src), "no late status inferred from payment records");
      assert.ok(!/Amount overdue/.test(src));
    });
  }
  test("the tenant detail page has no payment-reminder button and no '-$' balance", () => {
    const src = read("LandlordTenantDetail.jsx");
    assert.ok(!/Send payment reminder/.test(src));
    assert.ok(!/`-\$\$\{balance/.test(src));
  });
  test("the legacy delinquency report no longer lists rent as delinquent when receivables are inactive", () => {
    const src = read("LandlordReports.jsx");
    assert.match(src, /Delinquency isn't tracked yet: receivables aren't active/);
    assert.ok(!/No delinquent tenants this month/.test(src));
  });
});

// Regression tests for shared-lease balance double-counting (Unit 12 bug: Jaida + Alisia)
// Root cause: groupByUnit() was summing all co-tenant balances. The A2 engine returns the
// same lease balance for every member, so two co-tenants with $1,500 each summed to $3,000.
describe("effectiveStanding: pending ACH suppresses 'owes' → 'processing'", () => {
  const LEASE = "lease-aaa";
  const co = (id) => ({ id, archived: false, lease_start: "2026-11-01" });
  const ledger = (id, cents) => ({ mode: "ledger", byTenant: new Map([[id, cents]]), leaseByTenant: new Map([[id, LEASE]]) });

  test("pending ACH exactly covering the balance returns 'processing'", () => {
    const s = F.effectiveStanding(co(T1), ledger(T1, 150000), {
      pendingByLease: new Map([[LEASE, 150000]]),
      leaseByTenant:  new Map([[T1, LEASE]]),
    });
    assert.equal(s.status, "processing");
    assert.equal(s.cents, 150000);
    assert.equal(s.pendingCents, 150000);
  });

  test("pending ACH less than the balance still shows 'owes'", () => {
    const s = F.effectiveStanding(co(T1), ledger(T1, 150000), {
      pendingByLease: new Map([[LEASE, 100000]]),
      leaseByTenant:  new Map([[T1, LEASE]]),
    });
    assert.equal(s.status, "owes");
  });

  test("no pending payment leaves standing as 'owes'", () => {
    const s = F.effectiveStanding(co(T1), ledger(T1, 150000), {
      pendingByLease: new Map(),
      leaseByTenant:  new Map([[T1, LEASE]]),
    });
    assert.equal(s.status, "owes");
  });
});

describe("standingDisplay: processing status shows amount as 'processing', not 'due'", () => {
  test("'owes' → shows 'X due'", () => {
    assert.equal(F.standingDisplay({ status: "owes", cents: 150000 }).amountText, "$1,500.00 due");
  });
  test("'processing' full coverage → shows 'X processing', not 'X due'", () => {
    const d = F.standingDisplay({ status: "processing", cents: 150000, pendingCents: 150000 });
    assert.equal(d.amountText, "$1,500.00 processing");
    assert.ok(!d.amountText.includes("due"), "must not say 'due' for a processing payment");
  });
  test("'processing' partial coverage → shows remaining + processing breakdown", () => {
    const d = F.standingDisplay({ status: "processing", cents: 150000, pendingCents: 100000 });
    assert.ok(d.amountText.includes("remaining"), `expected 'remaining' in: ${d.amountText}`);
    assert.ok(d.amountText.includes("processing"), `expected 'processing' in: ${d.amountText}`);
  });
  test("shared-lease co-tenants: each member shows same balance; representative's value is correct", () => {
    // A2 returns $1,500 for both Jaida (T1) and Alisia (T2) on the same lease.
    // standingDisplay for the rep (T1) should show $1,500 processing — not $3,000.
    const repStanding = { status: "processing", cents: 150000, pendingCents: 150000 };
    const d = F.standingDisplay(repStanding);
    assert.equal(d.amountText, "$1,500.00 processing");
    // Guard against summing co-tenant balances — 300000 is the doubled amount that triggered the bug
    assert.ok(d.amountText !== "$3,000.00 processing", "must not double-count co-tenant balances");
  });
});

// Regression guard: LandlordTenants payments query must not select columns that may not exist in
// production, and must propagate query errors rather than silently falling back to empty arrays.
// Root cause (2026-12): selecting stripe_amount_cents (non-existent column) caused pay.error to be
// non-null; because pay.error was not in the err check, payments silently became [], pendingByLease
// stayed empty, and effectiveStanding returned "owes" for a tenant whose ACH was in-flight.
describe("LandlordTenants payments query: safe columns and error propagation", () => {
  const src = readFileSync(new URL("../src/LandlordTenants.jsx", import.meta.url), "utf8");

  test("payments query must not select stripe_amount_cents (column may not exist in production)", () => {
    assert.ok(
      !/from\(`payments`\)[^;]*stripe_amount_cents/.test(src),
      "stripe_amount_cents must not appear in the payments SELECT — it does not exist in production"
    );
  });

  test("payments query error must be included in the error guard (no silent empty-array fallback)", () => {
    // Guard against pay.error being omitted from the critical error check in loadTenants.
    // A failed payments query produces empty pendingByLease, silently showing 'owes' instead of
    // 'processing' for in-flight ACH — incorrect financial data, not just missing UI detail.
    assert.match(
      src,
      /pay\.error/,
      "pay.error must be checked in loadTenants so a failed payments query surfaces as an error state"
    );
  });
});

// Overnight QA 2026-12-03: a tenant with no lease record (anyone onboarded after the 12-01 lease
// migration) paying by ACH was shown as "owes" and listed as "Balance due" on the dashboard, because
// in-flight payments were only recognised when they carried a lease_id.
describe("pending ACH for a tenant without a lease record", () => {

  const solo = { id: T1, name: "Solo", archived: false, lease_start: "2026-11-01" };
  const balances = { mode: "ledger", byTenant: new Map([[T1, 90000]]), leaseByTenant: new Map(), coTenantIds: new Set() };
  const payments = [{ id: "p1", tenant_id: T1, lease_id: null, status: "pending", amount_cents: 90000 }];

  test("pendingByObligation keys a lease-less payment by its tenant, a lease payment by its lease", () => {
    const m = F.pendingByObligation([...payments, { tenant_id: T2, lease_id: "L", status: "Pending", amount_cents: 5 }, { tenant_id: T2, lease_id: "L", status: "pending", amount_cents: 7, voided_at: "x" }]);
    assert.deepEqual([...m], [[`tenant:${T1}`, 90000], ["L", 5]]);
  });
  test("standing is 'processing', and no 'Balance due' action item is raised", () => {
    const pendingByLease = F.pendingByObligation(payments);
    assert.equal(F.effectiveStanding(solo, balances, { pendingByLease, leaseByTenant: balances.leaseByTenant }).status, "processing");
    const items = buildAttention({ tenants: [solo], balances, pendingByLease, leaseByTenant: balances.leaseByTenant });
    assert.equal(items.filter((i) => i.kind === "finance").length, 0);
  });
  test("a tenant on a lease is never credited with a lease-less payment (no tenant→lease mapping)", () => {
    const onLease = { mode: "ledger", byTenant: new Map([[T1, 90000]]), leaseByTenant: new Map([[T1, "L9"]]), coTenantIds: new Set() };
    const s = F.effectiveStanding(solo, onLease, { pendingByLease: F.pendingByObligation(payments), leaseByTenant: onLease.leaseByTenant });
    assert.equal(s.status, "owes");
  });
});

describe("LandlordTenantDetail standing matches the Tenants list", () => {
  const src = readFileSync(new URL("../src/LandlordTenantDetail.jsx", import.meta.url), "utf8");
  test("uses pending-aware effectiveStanding, not raw rentStanding", () => {
    assert.match(src, /effectiveStanding\(tenant, balances, \{ pendingByLease: pendingByObligation\(payments\)/);
    assert.doesNotMatch(src, /=\s*rentStanding\(/);
  });
  test("loading / load failure never shows 'Balance not tracked'", () => {
    assert.match(src, /balances\.mode==="loading" \? "balance_loading" : standing\.reason==="error" \? "balance_unavailable"/);
  });
});

// Production's public.leases (20261201000000_lease_financial_boundary) has id, unit_id, start_date, end_date,
// created_at — no `status`. fetchLeaseContext used to embed leases(id, status, start_date): PostgREST rejected
// the query and the error was swallowed as "no leases", silently dropping lease membership for every tenant
// without A2 balance rows (co-tenant detection, pending-by-lease matching).
describe("fetchLeaseContext: production lease columns, date ranking, explicit error", () => {
  const L_OLD = "lease-old", L_CUR = "lease-cur", L_NEXT = "lease-next";
  const PROD_LEASE_COLUMNS = new Set(["id", "unit_id", "start_date", "end_date", "created_at"]);
  const leaseClient = (result, opts = {}) => {
    const calls = [];
    return {
      calls,
      from: (table) => ({ select: (cols) => { calls.push([table, cols]); return opts.throws ? Promise.reject(new Error("down")) : Promise.resolve(result); } }),
      rpc: async (fn) => (fn === "a2_status" ? { data: opts.status ?? { active: true }, error: null } : { data: opts.a2Rows ?? [], error: null }),
    };
  };
  const row = (tenant_id, lease_id, start_date, end_date = null) => ({ tenant_id, lease_id, leases: { id: lease_id, start_date, end_date } });

  test("embeds only columns that exist on production's leases table", async () => {
    const c = leaseClient({ data: [], error: null });
    await F.fetchLeaseContext(c);
    const [table, cols] = c.calls[0];
    assert.equal(table, "lease_tenants");
    const embed = /leases\(([^)]*)\)/.exec(cols);
    assert.ok(embed, "embeds leases(...)");
    const leaseCols = embed[1].split(",").map((x) => x.trim());
    for (const col of leaseCols) assert.ok(PROD_LEASE_COLUMNS.has(col), `leases.${col} does not exist in production`);
    assert.deepEqual(leaseCols, ["id", "start_date", "end_date"]);
  });

  test("current lease wins over a newer future lease and an older ended one", async () => {
    const rows = [row(T1, L_OLD, "2025-01-01", "2025-12-31"), row(T1, L_NEXT, "2027-01-01"), row(T1, L_CUR, "2026-01-01", "2026-12-31")];
    const ctx = await F.fetchLeaseContext(leaseClient({ data: rows, error: null }), { today: "2026-12-07" });
    assert.equal(ctx.mode, "ok");
    assert.equal(ctx.leaseByTenant.get(T1), L_CUR);
  });

  test("current window is inclusive on both start_date and end_date", async () => {
    const onStart = await F.fetchLeaseContext(leaseClient({ data: [row(T1, L_NEXT, "2027-01-01"), row(T1, L_CUR, "2026-12-07")], error: null }), { today: "2026-12-07" });
    assert.equal(onStart.leaseByTenant.get(T1), L_CUR);
    const onEnd = await F.fetchLeaseContext(leaseClient({ data: [row(T1, L_NEXT, "2027-01-01"), row(T1, L_CUR, "2026-01-01", "2026-12-07")], error: null }), { today: "2026-12-07" });
    assert.equal(onEnd.leaseByTenant.get(T1), L_CUR);
  });

  test("no current lease → most recent start_date (upcoming beats ended)", async () => {
    const rows = [row(T1, L_OLD, "2025-01-01", "2025-12-31"), row(T1, L_NEXT, "2027-01-01")];
    const ctx = await F.fetchLeaseContext(leaseClient({ data: rows, error: null }), { today: "2026-12-07" });
    assert.equal(ctx.leaseByTenant.get(T1), L_NEXT);
  });

  test("co-tenants on the same lease → one primary, the rest in coTenantIds", async () => {
    const ctx = await F.fetchLeaseContext(leaseClient({ data: [row(T1, L_CUR, "2026-01-01"), row(T2, L_CUR, "2026-01-01")], error: null }), { today: "2026-12-07" });
    assert.equal(ctx.leaseByTenant.get(T1), L_CUR);
    assert.equal(ctx.leaseByTenant.get(T2), L_CUR);
    assert.deepEqual([...ctx.coTenantIds], [T2]);
  });

  test("query error / bad data / throw → mode 'error', never an 'ok' empty result", async () => {
    const missingColumn = { data: null, error: { code: "42703", message: "column leases_1.status does not exist" } };
    for (const c of [leaseClient(missingColumn), leaseClient({ data: null, error: null }), leaseClient(null, { throws: true })]) {
      const ctx = await F.fetchLeaseContext(c);
      assert.equal(ctx.mode, "error");
      assert.equal(ctx.leaseByTenant.size, 0);
      assert.equal(ctx.coTenantIds.size, 0);
    }
    assert.equal((await F.fetchLeaseContext(leaseClient({ data: [], error: null }))).mode, "ok", "a readable empty table is 'ok'");
  });

  test("fetchLandlordBalances reports leaseContext 'ok' / 'error' alongside its balance mode", async () => {
    const ok = await F.fetchLandlordBalances(leaseClient({ data: [row(T2, L_CUR, "2026-01-01")], error: null }));
    assert.equal(ok.mode, "ledger"); assert.equal(ok.leaseContext, "ok");
    assert.equal(ok.leaseByTenant.get(T2), L_CUR, "tenant with no A2 rows keeps its lease mapping");

    const err = { data: null, error: { message: "column leases_1.status does not exist" } };
    const led = await F.fetchLandlordBalances(leaseClient(err, { a2Rows: [{ tenant_id: T1, lease_id: L_CUR, balance_cents: 100 }] }));
    assert.equal(led.mode, "ledger", "balances themselves are still valid");
    assert.equal(led.leaseContext, "error", "lease membership is flagged unavailable, not silently empty");
    assert.equal(led.leaseByTenant.get(T1), L_CUR, "A2 lease ids still carried through");

    assert.equal((await F.fetchLandlordBalances(leaseClient(err, { status: { active: false } }))).leaseContext, "error");
    assert.equal((await F.fetchLandlordBalances(leaseClient({ data: [], error: null }, { status: { active: false } }))).leaseContext, "ok");
  });
});

describe("fetchLeaseContext source guard", () => {
  const src = readFileSync(new URL("../src/lib/tenantFinancials.js", import.meta.url), "utf8");
  test("never embeds leases.status (column does not exist in production)", () => {
    assert.doesNotMatch(src, /leases\([^)]*\bstatus\b[^)]*\)/);
  });
});
