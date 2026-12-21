// Saved banks: a signed-in tenant can only switch their own banks on or off. Only the server adds a bank. Real migration SQL, made-up ids.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const mig = readFileSync(new URL("../supabase/migrations/STAGED_20261221120000_lock_saved_banks.sql", import.meta.url), "utf8");
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("tenants can't add saved banks or change their Stripe ids, only switch them on or off", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  const run = (sql) => db.exec(sql);
  await run(`create role anon; create role authenticated; create role service_role;
    create table tenants(id int primary key);
    create table tenant_payment_methods(id int primary key, tenant_id int references tenants(id), stripe_customer_id text,
      stripe_payment_method_id text, bank_name text, last4 text, status text, created_at timestamptz default now());
    grant all on tenants, tenant_payment_methods to anon, authenticated, service_role;
    insert into tenants values (1);
    insert into tenant_payment_methods values (1, 1, 'cus_mine', 'pm_mine', 'Test Bank', '6789', 'active'),
                                              (2, 1, 'cus_mine', 'pm_old', 'Test Bank', '1111', 'inactive');`);
  await run(mig);

  const asTenant = (sql) => run(`set role authenticated; ${sql}; reset role;`).catch(async (e) => { await run("reset role"); throw e; });
  await assert.rejects(asTenant(`insert into tenant_payment_methods(id, tenant_id, stripe_customer_id, stripe_payment_method_id, status)
    values (3, 1, 'cus_someone_else', 'pm_someone_else', 'active')`), /permission denied/, "adding a bank from the browser");
  await assert.rejects(asTenant("update tenant_payment_methods set stripe_customer_id = 'cus_someone_else' where id = 1"), /permission denied/, "changing the Stripe customer");
  await assert.rejects(asTenant("update tenant_payment_methods set stripe_payment_method_id = 'pm_someone_else' where id = 1"), /permission denied/, "changing the bank");
  await assert.rejects(asTenant("delete from tenant_payment_methods where id = 2"), /permission denied/, "deleting rows");
  await assert.rejects(asTenant("update tenant_payment_methods set status = 'verified' where id = 1"), /status_check/, "a made-up status");

  // What the Wallet does: make another bank the default, then remove one.
  await asTenant("update tenant_payment_methods set status = 'inactive' where tenant_id = 1");
  await asTenant("update tenant_payment_methods set status = 'active' where id = 2");
  await asTenant("update tenant_payment_methods set status = 'removed' where id = 1");
  const rows = (await db.query("select id, status, stripe_payment_method_id from tenant_payment_methods order by id")).rows;
  assert.deepEqual(rows, [{ id: 1, status: "removed", stripe_payment_method_id: "pm_mine" }, { id: 2, status: "active", stripe_payment_method_id: "pm_old" }]);

  // The server (service role) still saves verified banks.
  await run("set role service_role; insert into tenant_payment_methods values (4, 1, 'cus_mine', 'pm_new', 'Test Bank', '2222', 'active'); reset role;");
  assert.equal((await db.query("select count(*)::int as n from tenant_payment_methods")).rows[0].n, 3);
});

test("the browser only ever changes a saved bank's status", () => {
  for (const file of ["src/Wallet.jsx", "src/RentPaymentScreen.jsx", "src/TenantOnboarding.jsx"]) {
    const code = src(file);
    const writes = [...code.matchAll(/from\("tenant_payment_methods"\)\s*\.(insert|upsert|delete|update)\(([^)]*)\)/g)];
    for (const [, verb, arg] of writes) {
      assert.equal(verb, "update", `${file} must not ${verb} saved banks`);
      assert.match(arg, /^\{\s*status:\s*"(active|inactive|removed)"\s*\}$/, `${file} updates only status`);
    }
  }
});
