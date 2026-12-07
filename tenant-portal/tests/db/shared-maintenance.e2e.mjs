// tests/db/shared-maintenance.e2e.mjs — shared maintenance on a lease, against real Auth + PostgREST + Postgres.
// Run: E2E_EXTRA=STAGED_20261208000000_lease_shared_maintenance tests/db/e2e-up.sh && node --test tests/db/shared-maintenance.e2e.mjs
// Without the staged migration the "lease-mates see it" tests fail: that is today's production behaviour
// (only the co-tenant who filed a request can see it). Every isolation test passes either way.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { AUTH, SERVICE, psql, T, LANDLORD, PASSWORD, http, rest, onboard, login } from "./e2e/helpers.mjs";

const TT = { ...T, zed: "00000000-0000-0000-0000-000000000b81", yan: "00000000-0000-0000-0000-000000000b82" };
const UNIT = { 4: "00000000-0000-0000-0000-000000000004", 8: "00000000-0000-0000-0000-000000000008", 6: "00000000-0000-0000-0000-000000000006" };
// The tenant app's column list (src/lib/maintenanceColumns.js) — select("*") is refused by the 20261117 column grants.
const COLS = "id,tenant_id,unit_id,category,title,description,status,priority,notes,created_at";
const S = {};

// MaintenanceRequestForm.jsx: insert as yourself, open, then read the id back.
async function file(who, tenantId, unitId, title) {
  const r = await rest(`/maintenance_requests?select=id`, { method: "POST", token: S[who].token, headers: { Prefer: "return=representation" },
    body: { tenant_id: tenantId, unit_id: unitId, category: "Plumbing", title, description: `${title} (filed by ${who})`, priority: "normal", status: "open" } });
  assert.equal(r.status, 201, `${who} could not file a request: ${JSON.stringify(r.json)}`);
  return r.json[0].id;
}
const visible = async (who, id) => (await rest(`/maintenance_requests?select=${COLS}&id=eq.${id}`, { token: S[who].token })).json || [];
const comments = async (who, id) => (await rest(`/maintenance_comments?select=body,visible_to_tenant,author_id&request_id=eq.${id}&order=created_at`, { token: S[who].token })).json || [];
const comment = (who, id, body, extra = {}) => rest(`/maintenance_comments?select=id`, { method: "POST", token: S[who].token,
  headers: { Prefer: "return=representation" }, body: { request_id: id, author_id: S[who].userId, author_name: who, body, visible_to_tenant: true, ...extra } });

before(async () => {
  assert.equal((await fetch(AUTH + "/health")).status, 200, "Auth server not running (tests/db/e2e-up.sh)");
  psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
  await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
  psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
  S.landlord = { token: await login(LANDLORD.email) };
  for (const [k, email, name] of [["ava", "ava@test.invalid", "Ava Three"], ["ben", "ben@test.invalid", "Ben Three"], ["cal", "cal@test.invalid", "Cal Three"],
    ["maya", "maya@test.invalid", "Maya Shared"], ["sam", "sam@test.invalid", "Sam Solo"], ["fay", "fay@test.invalid", "Fay Original"],
    ["gus", "gus@test.invalid", "Gus Added"], ["zed", "zed@test.invalid", "Zed Former"], ["yan", "yan@test.invalid", "Yan Current"]]) {
    S[k] = await onboard(TT[k], email, name);
  }
  psql(`update tenants set archived = true where id = '${TT.zed}'`);    // moved out; lease 8a ended 2026-10-31
  S.zedOld = psql(`insert into maintenance_requests (tenant_id, unit_id, title, status, created_at) values ('${TT.zed}', '${UNIT[8]}', 'Old tenancy: bedroom window', 'resolved', '2026-09-01') returning id`).split("\n")[0];
});

describe("three co-tenants share one request (Unit 4)", () => {
  test("A files; B and C both see it; the landlord sees exactly one", async () => {
    S.req = await file("ava", TT.ava, UNIT[4], "Kitchen sink leaking");
    assert.equal((await visible("ben", S.req)).length, 1, "Ben (same lease) must see Ava's request");
    assert.equal((await visible("cal", S.req)).length, 1, "Cal (same lease) must see Ava's request");
    const all = (await rest(`/maintenance_requests?select=id&unit_id=eq.${UNIT[4]}`, { token: S.landlord.token })).json;
    assert.equal(all.length, 1, "landlord sees one request, not one per co-tenant");
  });

  test("the request stays attributed to the filer", async () => {
    const [r] = await visible("ben", S.req);
    assert.equal(r.tenant_id, TT.ava);
  });

  test("landlord reply reaches every lease member; internal notes reach none", async () => {
    let r = await rest(`/maintenance_comments`, { method: "POST", token: S.landlord.token, body: { request_id: S.req, author_id: LANDLORD.id, author_type: "landlord", body: "Plumber booked Tuesday", visible_to_tenant: true } });
    assert.ok(r.status < 300, JSON.stringify(r.json));
    r = await rest(`/maintenance_comments`, { method: "POST", token: S.landlord.token, body: { request_id: S.req, author_id: LANDLORD.id, author_type: "landlord", body: "INTERNAL: vendor quote $480", visible_to_tenant: false } });
    assert.ok(r.status < 300, JSON.stringify(r.json));
    for (const who of ["ava", "ben", "cal"]) {
      const c = await comments(who, S.req);
      assert.ok(c.some((x) => x.body === "Plumber booked Tuesday"), `${who} must see management's reply`);
      assert.ok(!c.some((x) => /INTERNAL/.test(x.body)), `${who} must not see the internal note`);
    }
  });

  test("B adds an update; A and the landlord see it, attributed to B", async () => {
    const r = await comment("ben", S.req, "Water is under the cabinet too");
    assert.equal(r.status, 201, `Ben could not comment: ${JSON.stringify(r.json)}`);
    const a = await comments("ava", S.req);
    assert.ok(a.some((x) => x.body === "Water is under the cabinet too" && x.author_id === S.ben.userId));
    const l = await comments("landlord", S.req);
    assert.equal(l.filter((x) => x.body === "Water is under the cabinet too").length, 1, "exactly one copy");
  });

  test("B cannot post as A, nor as management, nor an internal note", async () => {
    assert.notEqual((await comment("ben", S.req, "spoof", { author_id: S.ava.userId })).status, 201);
    assert.notEqual((await comment("ben", S.req, "spoof", { author_type: "landlord" })).status, 201);
    assert.notEqual((await comment("ben", S.req, "spoof", { visible_to_tenant: false })).status, 201);
  });

  test("status changes by the landlord are what every member reads", async () => {
    await rest(`/maintenance_requests?id=eq.${S.req}`, { method: "PATCH", token: S.landlord.token, body: { status: "in_progress" } });
    for (const who of ["ava", "ben", "cal"]) assert.equal((await visible(who, S.req))[0].status, "in_progress");
    await rest(`/maintenance_requests?id=eq.${S.req}`, { method: "PATCH", token: S.landlord.token, body: { status: "resolved", resolved_at: new Date().toISOString() } });
    for (const who of ["ava", "ben", "cal"]) assert.equal((await visible(who, S.req))[0].status, "resolved", "resolved request stays in history");
  });

  test("B cannot edit A's request or file one in A's name", async () => {
    const p = await rest(`/maintenance_requests?id=eq.${S.req}&select=id`, { method: "PATCH", token: S.ben.token, headers: { Prefer: "return=representation" }, body: { title: "hijacked" } });
    assert.ok(p.status >= 400 || (Array.isArray(p.json) && p.json.length === 0), "Ben's edit must not apply");
    assert.equal(psql(`select title from maintenance_requests where id='${S.req}'`), "Kitchen sink leaking");
    const f = await rest(`/maintenance_requests`, { method: "POST", token: S.ben.token, body: { tenant_id: TT.ava, unit_id: UNIT[4], title: "as Ava", status: "open" } });
    assert.ok(f.status >= 400, "filing in a lease-mate's name must be refused");
  });

  test("co-tenants still cannot read contractor credentials", async () => {
    const r = await rest(`/maintenance_requests?select=vendor_pin,vendor_token&id=eq.${S.req}`, { token: S.ben.token });
    assert.ok(r.status >= 400, `vendor_pin must not be readable: ${r.status}`);
  });
});

describe("isolation holds", () => {
  test("other units, and a tenant with an id in hand, see nothing", async () => {
    for (const who of ["maya", "sam", "fay", "yan"]) {
      assert.equal((await visible(who, S.req)).length, 0, `${who} must not see Unit 4's request`);
      assert.equal((await comments(who, S.req)).length, 0, `${who} must not see Unit 4's comments`);
      assert.notEqual((await comment(who, S.req, "intrusion")).status, 201, `${who} must not comment on Unit 4's request`);
    }
  });

  test("listing without a filter returns only the caller's lease", async () => {
    const r = (await rest(`/maintenance_requests?select=id,unit_id`, { token: S.sam.token })).json;
    assert.ok(r.every((x) => x.unit_id === "00000000-0000-0000-0000-000000000002"));
  });

  test("a new tenancy does not see the previous tenant's requests, and the former tenant does not see the new ones", async () => {
    assert.equal((await visible("yan", S.zedOld)).length, 0, "Yan must not see Zed's old request");
    const yanReq = await file("yan", TT.yan, UNIT[8], "Heater noisy");
    assert.equal((await visible("zed", yanReq)).length, 0, "Zed (moved out) must not see the new tenant's request");
    assert.equal((await visible("zed", S.zedOld)).length, 1, "Zed keeps their own history");
  });

  test("a co-tenant added to the unit but never put on the lease (Gus) is not a lease member", async () => {
    const gusReq = await file("gus", TT.gus, UNIT[6], "Door sticks");
    assert.equal((await visible("fay", gusReq)).length, 0, "documented: Fay does not see Gus's request until Gus is added to the lease");
  });
});
