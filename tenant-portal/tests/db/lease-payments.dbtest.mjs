// Database-backed tests: shared-lease payment protections against a REAL Postgres built from the
// repo's migrations (tests/db/reset.sh). Nothing here mocks a balance — every figure comes from the
// production SQL functions (a2_pay_rent_internal, a2_tenant_ledger, a2_lease_balances,
// acquire_payment_token) running on real rows.
//
// Stripe is NOT called. Webhook outcomes are simulated by making the same row changes the shared
// handler (supabase/functions/_shared/stripe-events.js) makes: status 'paid' + paid_at, status
// 'failed', and a payment_returns row for an ACH return. These are controlled simulations, not
// Stripe test-mode transactions.
//
// Run: npm run test:db   (needs Docker Postgres on localhost:55432 — see tests/db/README.md)
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = { ...process.env, PGHOST: process.env.PGHOST || "localhost", PGPORT: process.env.PGPORT || "55432",
  PGUSER: process.env.PGUSER || "postgres", PGPASSWORD: process.env.PGPASSWORD || "postgres", PGDATABASE: "modus_test" };

const T = { alisia: "00000000-0000-0000-0000-0000000001a1", jaida: "00000000-0000-0000-0000-0000000001a2", solo: "00000000-0000-0000-0000-0000000001a3" };
const USER = { alisia: "00000000-0000-0000-0000-0000000000a1", jaida: "00000000-0000-0000-0000-0000000000a2", landlord: "00000000-0000-0000-0000-00000000aa01" };
const LEASE = "00000000-0000-0000-0000-0000000002a0";
const UNIT12 = "00000000-0000-0000-0000-000000000012";

const psql = (sql) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], { env, encoding: "utf8" }).trim();
const json = (sql) => JSON.parse(psql(sql));
// Run as a signed-in Supabase user (RLS and auth.uid() apply), like the browser client.
const asUser = (uid, sql) => psql(`begin; set local request.jwt.claims='{"sub":"${uid}","role":"authenticated"}'; set local role authenticated; ${sql}; commit;`)
  .split("\n").filter((l) => !/^(BEGIN|SET|COMMIT)$/.test(l));
const due = (tenant) => json(`select a2_pay_rent_internal('${tenant}') - 'rent_lines' - 'other_lines'`);
const ledgerBalance = (uid) => {
  const rows = asUser(uid, "select balance_cents from a2_tenant_ledger(null)");
  return Number(rows[rows.length - 1]);
};
const netIncome = () => Number(psql(`select coalesce(sum(l.credit_cents - l.debit_cents),0) from journal_lines l join gl_accounts a on a.id = l.account_id where a.type = 'income'`));
const insertPending = (tenant, pi) => psql(`insert into payments (tenant_id, unit_id, lease_id, amount_cents, platform_fee_cents, owner_stripe_account,
  status, stripe_payment_intent_id, source, category, origin) values ('${tenant}', '${UNIT12}', '${LEASE}', 150000, 7500, 'acct_test_fixture',
  'pending', '${pi}', 'ach', 'Rent', 'tenant_pay_rent')`);
const settle = (pi) => psql(`update payments set status = 'paid', paid_at = now() - interval '1 minute' where stripe_payment_intent_id = '${pi}'`);
const fail = (pi) => psql(`update payments set status = 'failed' where stripe_payment_intent_id = '${pi}' and lower(status) = 'pending'`);

function reset() {
  execFileSync(path.join(root, "tests/db/reset.sh"), {
    // MODUS_DB_STAGED=0 runs against production-equivalent schema only (without the staged fixes).
    env: { ...env, EXTRA_MIGRATIONS: process.env.MODUS_DB_STAGED === "0" ? "" : "STAGED_20261203000000_co_tenant_ledger_receipts STAGED_20261203000100_acquire_payment_token_fix" },
    stdio: "pipe" });
  execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", path.join(root, "tests/db/fixture.sql")], { env, stdio: "pipe" });
}

let available = true;
try { execFileSync("psql", ["-X", "-At", "-d", "postgres", "-c", "select 1"], { env: { ...env, PGDATABASE: "postgres" }, stdio: "pipe" }); }
catch { available = false; }

describe("shared lease payments (real Postgres)", { skip: !available && "no local Postgres on PGHOST:PGPORT" }, () => {
  before(reset);

  it("a $1,500 shared lease is one $1,500 obligation, payable by either tenant", () => {
    for (const t of [T.alisia, T.jaida]) {
      const d = due(t);
      assert.equal(d.open_rent_cents, 150000);
      assert.equal(d.payable_cents, 150000);
    }
    const rows = asUser(USER.landlord, "select open_cents from a2_lease_balances()");
    assert.deepEqual(rows, ["150000"], "landlord sees one lease obligation, not two");
  });

  it("two co-tenants racing: the database grants exactly one payment slot", async () => {
    const run = (tenant, i) => new Promise((resolve) => {
      const p = spawn("psql", ["-X", "-At", "-c", `select is_new from acquire_payment_token('${tenant}', 'race-${i}', '${LEASE}')`], { env });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.on("close", () => resolve(out.trim()));
    });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => run(i % 2 ? T.jaida : T.alisia, i)));
    assert.equal(results.filter((r) => r === "t").length, 1, `exactly one new slot: ${results}`);
    assert.equal(psql(`select count(*) from payment_idempotency_tokens where lease_id = '${LEASE}' and status = 'pending'`), "1");
    psql("update payment_idempotency_tokens set status = 'committed'");
  });

  it("a slot held open in a transaction blocks the co-tenant before either completes", async () => {
    const holder = spawn("psql", ["-X", "-At", "-c",
      `begin; select is_new from acquire_payment_token('${T.alisia}', 'held', '${LEASE}'); select pg_sleep(1.5); commit;`], { env });
    let held = ""; holder.stdout.on("data", (d) => { held += d; });
    const done = new Promise((r) => holder.on("close", r));
    await new Promise((r) => setTimeout(r, 400));
    const second = psql(`select is_new from acquire_payment_token('${T.jaida}', 'second', '${LEASE}')`);
    await done;
    assert.match(held, /^t$/m);
    assert.notEqual(second, "t", "the co-tenant must not get a second slot");
    psql("update payment_idempotency_tokens set status = 'committed'");
  });

  it("processing: both tenants owe $0 more, the landlord still shows it uncollected", () => {
    insertPending(T.jaida, "pi_pending");
    for (const t of [T.alisia, T.jaida]) {
      const d = due(t);
      assert.equal(d.pending_cents, 150000);
      assert.equal(d.payable_cents, 0, "no second payment can be initiated while one is processing");
      assert.equal(d.open_rent_cents, 150000, "pending is not settled");
    }
    assert.equal(netIncome(), 0, "pending payment is not a collection");
    assert.deepEqual(asUser(USER.landlord, "select open_cents from a2_lease_balances()"), ["150000"]);
  });

  it("a failed ACH payment restores the shared payable balance", () => {
    fail("pi_pending");
    for (const t of [T.alisia, T.jaida]) assert.equal(due(t).payable_cents, 150000);
    assert.equal(netIncome(), 0);
  });

  it("settlement clears the lease for both tenants and is collected exactly once", () => {
    insertPending(T.jaida, "pi_settle");
    settle("pi_settle");
    settle("pi_settle");   // duplicate webhook delivery
    for (const t of [T.alisia, T.jaida]) {
      const d = due(t);
      assert.equal(d.open_rent_cents, 0);
      assert.equal(d.payable_cents, 0);
    }
    assert.equal(netIncome(), 150000);
    assert.deepEqual(asUser(USER.landlord, "select count(*) from a2_lease_balances() where open_cents > 0"), ["0"]);
  });

  it("each co-tenant's ledger balance agrees with Pay Rent, and the payer is named", () => {
    assert.equal(ledgerBalance(USER.jaida), 0);
    assert.equal(ledgerBalance(USER.alisia), 0, "the co-tenant who did not pay must not see $1,500 still due");
    const alisiaRows = asUser(USER.alisia, "select description from a2_tenant_ledger(null) where kind = 'payment'");
    assert.deepEqual(alisiaRows, ["Payment · Rent · Stripe Pay Rent · Paid by Jaida Test"]);
  });

  it("a late payment_failed after settlement does not reopen the balance", () => {
    fail("pi_settle");   // the handler only fails a still-pending row
    assert.equal(psql("select status from payments where stripe_payment_intent_id = 'pi_settle'"), "paid");
    assert.equal(due(T.alisia).payable_cents, 0);
  });

  it("an ACH return after success restores the shared balance and reverses the income", () => {
    psql(`insert into payment_returns (payment_id, kind, amount_cents, returned_on, reason, stripe_dispute_id)
          select id, 'ach_return', 150000, a2_today(), 'insufficient_funds', 'dp_test' from payments where stripe_payment_intent_id = 'pi_settle'`);
    for (const t of [T.alisia, T.jaida]) assert.equal(due(t).payable_cents, 150000);
    assert.equal(netIncome(), 0);
    assert.equal(ledgerBalance(USER.alisia), 150000);
    assert.equal(ledgerBalance(USER.jaida), 150000);
  });

  it("a tenant without a lease record can still acquire a payment slot (no overload ambiguity)", () => {
    assert.equal(psql(`select is_new from acquire_payment_token(p_tenant => '${T.solo}', p_context => 'solo')`), "t");
  });

  it("a stale pending lease slot expires after 48 hours instead of blocking the lease forever", () => {
    psql(`update payment_idempotency_tokens set status = 'committed' where status = 'pending'`);
    psql(`select acquire_payment_token('${T.jaida}', 'stuck', '${LEASE}')`);
    psql(`update payment_idempotency_tokens set expires_at = now() - interval '1 minute' where context = 'stuck'`);
    assert.equal(psql(`select is_new from acquire_payment_token('${T.alisia}', 'fresh', '${LEASE}')`), "t");
  });

  it("only the service role can acquire payment slots", () => {
    for (const role of ["anon", "authenticated"]) {
      assert.equal(psql(`select bool_or(has_function_privilege('${role}', p.oid, 'execute')) from pg_proc p where proname = 'acquire_payment_token'`), "f", role);
    }
    assert.equal(psql(`select bool_and(has_function_privilege('service_role', p.oid, 'execute')) from pg_proc p where proname = 'acquire_payment_token'`), "t");
  });

  it("a tenant cannot read another lease's ledger", () => {
    const rows = asUser("00000000-0000-0000-0000-0000000000a3", `select count(*) from a2_tenant_ledger('${T.jaida}')`);
    assert.deepEqual(rows, ["0"]);
  });
});
