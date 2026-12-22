// tests/db/payments-writes.e2e.mjs — real Auth + PostgREST + Postgres. Only management can write payments from the
// browser (STAGED_20261223000000_payments_landlord_only_writes). Synthetic people only.
// Run after the local stack is up with that migration applied (tests/db/e2e-up.sh; E2E_EXTRA=...).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { psql, T, LANDLORD, PASSWORD, AUTH, SERVICE, http, rest, login, onboard } from "./e2e/helpers.mjs";

let ava, landlord;
const row = (extra = {}) => ({ tenant_id: T.ava, category: "Rent", amount_cents: 180000, paid_at: "2027-01-02T12:00:00Z", source: "zelle", status: "paid", ...extra });
before(async () => {
  await onboard(T.ava, "ava@test.invalid", "Ava Three").catch(() => {});
  ava = await login("ava@test.invalid");
  psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
  await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
  psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
  landlord = (await login(LANDLORD.email)) || (await login("landlord@modus.test"));   // the browser harnesses rename it
  assert.ok(landlord, "landlord signed in");
});

test("a tenant cannot record a payment for themselves", async () => {
  const before = psql(`select count(*) from payments where tenant_id = '${T.ava}'`);
  const r = await rest("/payments", { method: "POST", token: ava, body: row() });
  assert.ok(r.status >= 400, `tenant insert refused (got ${r.status})`);
  assert.equal(psql(`select count(*) from payments where tenant_id = '${T.ava}'`), before);
});

test("a tenant cannot change or delete an existing payment", async () => {
  const id = psql(`insert into payments (tenant_id, category, amount_cents, status, source) values ('${T.ava}', 'Rent', 100, 'pending', 'ach') returning id`).split("\n")[0];
  const up = await rest(`/payments?id=eq.${id}`, { method: "PATCH", token: ava, body: { status: "paid", amount_cents: 999999 } });
  const del = await rest(`/payments?id=eq.${id}`, { method: "DELETE", token: ava });
  assert.equal(psql(`select status || ':' || amount_cents from payments where id = '${id}'`), "pending:100", `update ${up.status}, delete ${del.status}`);
});

test("management can still record a payment (Record payment), and the server can too", async () => {
  const n0 = Number(psql(`select count(*) from payments where tenant_id = '${T.ava}' and amount_cents in (111, 222)`));
  const a = await rest("/payments", { method: "POST", token: landlord, body: row({ amount_cents: 111 }) });
  assert.ok(a.status < 300, `landlord insert ${a.status} ${JSON.stringify(a.json)}`);
  const s = await rest("/payments", { method: "POST", token: SERVICE, body: row({ amount_cents: 222, status: "pending", source: "ach" }) });
  assert.ok(s.status < 300, `service insert ${s.status}`);
  assert.equal(Number(psql(`select count(*) from payments where tenant_id = '${T.ava}' and amount_cents in (111, 222)`)), n0 + 2);
});
