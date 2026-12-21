// Fixes from the 2026-12-20 review, against the real migrations in PGlite. Made-up people.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const CHAIN = ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
  "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window",
  "STAGED_20261219230000_prepaid_last_month_rent"];

async function ledgerDb(t) {
  const db = new PGlite({ extensions: { pgcrypto } }); t.after(() => db.close());
  await db.exec(read("./db/base_schema.sql"));
  for (const m of CHAIN) await db.exec(mig(m));
  await db.exec(read("./db/fixture.sql"));
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  return { db, rows, val: async (sql) => (await rows(`select ${sql} as v`))[0].v };
}

test("old pet rent, water and electric payments reach the books as tenant income; balances do not move", async (t) => {
  const { db, rows, val } = await ledgerDb(t);
  const [who] = await rows("select t.id tenant, t.unit_id unit from tenants t join units u on u.id=t.unit_id join properties p on p.id=u.property_id where p.accounting_entity_id is not null order by t.id limit 1");
  const ids = [];
  for (const [c, cents] of [["Pet Rent", 3000], ["Water & Sewer", 5000], ["Electric", 10394]])
    ids.push((await rows("insert into payments(tenant_id,unit_id,category,amount_cents,paid_at,source,status) values ($1,$2,$3,$4,'2026-07-01','manual','paid') returning id", [who.tenant, who.unit, c, cents]))[0].id);
  for (const id of ids) await db.query("select a1_sync('payment',$1)", [id]);
  assert.equal(await val("(select count(*)::int from posting_exceptions where code='unknown_category' and resolved_at is null)"), 3, "the stuck state the fix starts from");
  const balances = "select * from a2_tenant_balances(a2_today(),null,null) order by 1";
  const before = await rows(balances), other = await val("(a1_payment_account('Nonsense')).err");

  await db.exec(mig("STAGED_20261220151000_post_old_extra_payments"));
  await db.exec(mig("STAGED_20261220151000_post_old_extra_payments"));   // a second run changes nothing
  const credited = await rows("select a.code, l.credit_cents::int c from journal_lines l join journal_entries e on e.id=l.journal_entry_id join gl_accounts a on a.id=l.account_id where e.source_id = any($1::uuid[]) and l.credit_cents>0 order by 2", [ids]);
  assert.deepEqual(credited.map((r) => [r.code, r.c]), [["4200", 3000], ["4200", 5000], ["4200", 10394]]);
  assert.equal(await val("(select count(*)::int from posting_exceptions where code='unknown_category' and resolved_at is null)"), 0);
  assert.deepEqual(await rows(balances), before, "tenant balances unchanged");
  assert.equal(await val("(a1_payment_account('Nonsense')).err"), other, "unknown names are still refused");
  assert.equal(await val("(a1_payment_account('Rent')).code"), "4000");
});

test("signed-out visitors can no longer list open charges; signed-in triggers keep their lookups", async (t) => {
  const { db, val } = await ledgerDb(t);
  await db.exec(`do $$ begin
    if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
    if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if; end $$;`);
  const stubs = [["resolve_owner_id_by_email(text)", "resolve_owner_id_by_email(p_email text) returns uuid", "select null::uuid"],
    ["is_manager_for_tenant(uuid,uuid)", "is_manager_for_tenant(p_manager_id uuid, p_tenant_id uuid) returns boolean", "select false"],
    ["revoke_manager_role(uuid)", "revoke_manager_role(p_manager_user_id uuid) returns void", "select"]];
  for (const [sig, def, body] of stubs)
    if (!(await val(`to_regprocedure('public.${sig}') is not null`))) await db.exec(`create function public.${def} language sql as $f$${body}$f$;`);
  await db.exec("grant execute on all functions in schema public to public;");   // the default the bug came from
  const can = (role, f) => val(`has_function_privilege('${role}', 'public.${f}', 'execute')`);
  assert.equal(await can("anon", "a2_open_charges_internal(date,uuid)"), true, "starts open, like production");

  await db.exec(mig("STAGED_20261220150000_close_public_charge_list"));
  await db.exec(mig("STAGED_20261220150000_close_public_charge_list"));
  for (const role of ["anon", "authenticated"]) assert.equal(await can(role, "a2_open_charges_internal(date,uuid)"), false, role);
  assert.equal(await can("service_role", "a2_open_charges_internal(date,uuid)"), true);
  for (const f of ["resolve_owner_id_by_email(text)", "is_manager_for_tenant(uuid,uuid)", "a2_tenant_balances(date,text,uuid)", "a2_aging(date,text,uuid)"]) {
    assert.equal(await can("anon", f), false, `${f} closed to signed-out visitors`);
    assert.equal(await can("authenticated", f), true, `${f} still works signed in`);
  }
});

test("a new contractor link starts the wrong-PIN count again", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create table public.maintenance_requests (id int primary key, vendor_token text, vendor_pin text); insert into public.maintenance_requests values (1,'old','1234');");
  await db.exec(mig("STAGED_20261220152000_vendor_pin_lockout"));
  const failures = async () => (await db.query("select vendor_pin_failures v from maintenance_requests")).rows[0].v;
  assert.equal(await failures(), 0);
  await db.exec("update maintenance_requests set vendor_pin_failures=10");
  await db.exec("update maintenance_requests set vendor_pin='5678'");
  assert.equal(await failures(), 10, "other edits keep the count");
  await db.exec("update maintenance_requests set vendor_token='new', vendor_pin='4321'");
  assert.equal(await failures(), 0);
});
