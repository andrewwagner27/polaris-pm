// Last month's rent paid ahead: its own liability, never applied to open rent. Real ledger SQL, made-up people.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { PAYMENT_CATEGORIES, CHARGE_CATEGORIES, receiptLinesFromForm } from "../src/lib/accounting.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const mig = (n) => read(`../supabase/migrations/${n}.sql`);
const NAME = "STAGED_20261219230000_prepaid_last_month_rent";

test("the category can be recorded as a payment but never charged", () => {
  assert.equal(PAYMENT_CATEGORIES.find((c) => c.value === "Last Month's Rent")?.code, "2150");
  assert.ok(!CHARGE_CATEGORIES.some((c) => ["2100", "2150"].includes(c.code)));
  assert.deepEqual(receiptLinesFromForm([{ category: "Last Month's Rent", amount: "1250" }]).lines, [{ category: "Last Month's Rent", cents: 125000 }]);
});

test("prepaid rent posts to 2150, pays no open charge, and rolls back", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } }); t.after(() => db.close());
  const rows = async (sql) => (await db.query(sql)).rows, val = async (sql) => (await rows(`select ${sql} as v`))[0].v;
  await db.exec(read("./db/base_schema.sql"));
  for (const m of ["20261103000000_a1_ledger_foundation", "20261104000000_a2_receivables", "20261104120000_a2_aging_stub", "20261105000000_a3_financial_foundation",
    "20261120000000_ach_idempotency_tokens", "20261121000000_fix_idempotency_expiry", "20261201000000_lease_financial_boundary", "20261204000000_fix_14day_pending_window"]) await db.exec(mig(m));
  await db.exec(read("./db/fixture.sql"));
  const before = await rows("select c, (a1_payment_account(c)).* from unnest(array['Rent','Late Fee','Parking','Security Deposit','Deposits - Other','Nonsense','']) c");

  await db.exec(mig(NAME)); await db.exec(mig(NAME));   // a second run changes nothing
  assert.deepEqual(await rows("select c, (a1_payment_account(c)).* from unnest(array['Rent','Late Fee','Parking','Security Deposit','Deposits - Other','Nonsense','']) c"), before);
  assert.equal(await val("(a1_payment_account('Last Month''s Rent')).code"), "2150");
  assert.equal(await val("(select count(*)::int from gl_accounts where code='2150')"), await val("(select count(*)::int from accounting_entities)"));

  const [who] = await rows("select t.id tenant, t.unit_id unit from tenants t join units u on u.id=t.unit_id join properties p on p.id=u.property_id where p.accounting_entity_id is not null order by t.id limit 1");
  assert.ok(await val("a2_cutover()"), "receivables must be active, or the next checks prove nothing");
  const pay = async (category) => (await rows(`insert into payments(tenant_id,unit_id,category,amount_cents,paid_at,source,status) values ('${who.tenant}','${who.unit}','${category}',125000,now(),'manual','paid') returning id`))[0].id;
  const receipts = async (id) => val(`(select count(*)::int from a3_receipts('2099-01-01',null) where payment_id='${id}')`);
  const credited = async (id) => (await rows(`select a.code from journal_lines l join journal_entries e on e.id=l.journal_entry_id join gl_accounts a on a.id=l.account_id where e.source_id='${id}' and l.credit_cents>0`)).map((r) => r.code);

  const held = await pay("Last Month''s Rent");
  assert.deepEqual(await credited(held), ["2150"]);
  assert.equal(await receipts(held), 0, "held money must not count toward open charges");
  const rent = await pay("Rent");
  assert.ok((await credited(rent)).includes("4000"));   // plus the management fee
  assert.equal(await receipts(rent), 1, "ordinary rent still counts");

  await assert.rejects(db.exec(mig(`ROLLBACK_${NAME}`)), /reclassify them first/);
  await db.exec(`update payments set category='Security Deposit' where id='${held}'`);
  await db.exec(mig(`ROLLBACK_${NAME}`));
  assert.equal((await rows("select (a1_payment_account('Last Month''s Rent')).*"))[0].err, "unknown_category");
  for (const f of ["a3_receipts(date,uuid)", "a2_unlinked_receipts()", "a3_seed_chart(uuid)", "a1_payment_account(text)"]) assert.doesNotMatch(await val(`pg_get_functiondef('${f}'::regprocedure)`), /2150/);
});
