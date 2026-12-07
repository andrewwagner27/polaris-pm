// tests/db/cotenant-signup.e2e.mjs
// End-to-end: co-tenants on one lease are invited, accept, set a password, log in, and see the same shared
// lease — against a REAL Supabase Auth server (GoTrue), real PostgREST and Postgres with the repo migrations and
// the production tenant rules (tests/db/tenant_auth_layer.sql). Each step makes the same request the app does:
//   invite      = invite-tenant Edge Function: auth admin generateLink(type "invite", data { tenant_id, ... })
//   accept      = following the emailed link (GET /verify) -> session
//   claim       = src/lib/tenantClaim.js: PATCH tenants?id=eq.X&user_id=is.null { user_id }  (return=representation)
//   password    = onboarding "Set password": PUT /user { password }
//   login       = LoginScreen: POST /token?grant_type=password
// Setup: tests/db/e2e-up.sh  (local only).  Run: node --test tests/db/cotenant-signup.e2e.mjs
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const AUTH = process.env.E2E_AUTH_URL || "http://127.0.0.1:9999";
const REST = process.env.E2E_REST_URL || "http://127.0.0.1:3301";
const SECRET = process.env.E2E_JWT_SECRET || "local-test-secret-local-test-secret-0123";
const PG = ["-h", "localhost", "-p", process.env.PGPORT || "55432", "-U", "postgres", "-d", process.env.E2E_DB || "modus_e2e", "-At", "-v", "ON_ERROR_STOP=1"];
const psql = (sql) => execFileSync("psql", [...PG, "-c", sql], { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD || "postgres" } }).toString().trim();

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const sign = (claims) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64(claims);
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`; };
const SERVICE = sign({ role: "service_role", iss: "supabase", exp: Math.floor(Date.now() / 1000) + 3600 });

const T = { maya: "00000000-0000-0000-0000-000000000b11", noah: "00000000-0000-0000-0000-000000000b12", sam: "00000000-0000-0000-0000-000000000b21",
  ava: "00000000-0000-0000-0000-000000000b41", ben: "00000000-0000-0000-0000-000000000b42", cal: "00000000-0000-0000-0000-000000000b43",
  dee: "00000000-0000-0000-0000-000000000b51", eli: "00000000-0000-0000-0000-000000000b52", fay: "00000000-0000-0000-0000-000000000b61", gus: "00000000-0000-0000-0000-000000000b62" };
const UNIT1 = "00000000-0000-0000-0000-000000000001", UNIT4 = "00000000-0000-0000-0000-000000000004", LEASE1 = "00000000-0000-0000-0000-000000000c01";
const LANDLORD = { id: "00000000-0000-0000-0000-00000000aa01", email: "landlord@test.invalid" };
const PASSWORD = "Correct-Horse-Battery-9";

async function http(base, path, { method = "GET", token, body, headers = {}, redirect } = {}) {
  const res = await fetch(base + path, { method, redirect, headers: { "Content-Type": "application/json",
    apikey: SERVICE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}
const rest = (path, opts) => http(REST, path, opts);

// invite-tenant Edge Function: generateLink("invite"), falling back to a magic link when the email is already registered.
async function invite(tenantId, email, fullName) {
  const redirect_to = `http://localhost:5173/onboarding?tenant_id=${tenantId}`;
  let r = await http(AUTH, "/admin/generate_link", { method: "POST", token: SERVICE,
    body: { type: "invite", email, redirect_to, data: { full_name: fullName, tenant_id: tenantId, invited: true } } });
  let resent = false;
  if (r.status >= 400 && /already been registered|already registered|email_exists/i.test(JSON.stringify(r.json))) {
    r = await http(AUTH, "/admin/generate_link", { method: "POST", token: SERVICE, body: { type: "magiclink", email, redirect_to } });
    resent = true;
  }
  assert.ok(r.status < 300, `generateLink failed: ${r.status} ${JSON.stringify(r.json)}`);
  psql(`update tenants set invite_sent_at = now(), invite_email = '${email}' where id = '${tenantId}'`);
  return { link: r.json.action_link, resent };
}
// Clicking the emailed link: GoTrue verifies the token and redirects with the session in the URL fragment.
async function accept(link) {
  const u = new URL(link);
  const r = await http(AUTH, u.pathname.replace(/^\/auth\/v1/, "") + u.search, { redirect: "manual" });
  const loc = r.headers.get("location") || "";
  const frag = new URLSearchParams(loc.split("#")[1] || "");
  assert.ok(frag.get("access_token"), `no session after accepting invite: ${r.status} ${loc.slice(0, 200)}`);
  return { token: frag.get("access_token"), redirect: loc.split("#")[0] };
}
async function claim(token, tenantId) {                    // src/lib/tenantClaim.js, request for request
  const me = (await http(AUTH, "/user", { token })).json;
  const prof = await rest(`/profiles?select=role&id=eq.${me.id}`, { token });
  if (prof.status >= 400 || prof.json?.[0]?.role === "landlord") return { ok: false, reason: "management" };
  const r = await rest(`/tenants?id=eq.${tenantId}&user_id=is.null&select=id`, { method: "PATCH", token,
    headers: { Prefer: "return=representation" }, body: { user_id: me.id } });
  if (r.status >= 400) return { ok: false, reason: "mismatch", error: r.json };
  if (Array.isArray(r.json) && r.json.some(x => x.id === tenantId)) return { ok: true, userId: me.id };
  const mine = await rest(`/tenants?id=eq.${tenantId}&user_id=eq.${me.id}&select=id`, { token });
  return mine.json?.length ? { ok: true, userId: me.id } : { ok: false, reason: "mismatch" };
}
const setPassword = (token) => http(AUTH, "/user", { method: "PUT", token, body: { password: PASSWORD } });
async function login(email, password = PASSWORD) {
  const r = await http(AUTH, "/token?grant_type=password", { method: "POST", body: { email, password } });
  return r.status === 200 ? r.json.access_token : null;
}
async function onboard(tenantId, email, name) {           // invite -> accept -> claim -> password -> fresh login
  const { link } = await invite(tenantId, email, name);
  const { token, redirect } = await accept(link);
  assert.equal(redirect, `http://localhost:5173/onboarding?tenant_id=${tenantId}`, "invite lands on this tenant's onboarding");
  const c = await claim(token, tenantId);
  assert.ok(c.ok, `${name} could not claim their record: ${JSON.stringify(c)}`);
  assert.ok((await setPassword(token)).status < 300, "password set");
  const fresh = await login(email);
  assert.ok(fresh, `${name} cannot log in with their new password`);
  return { token: fresh, userId: c.userId };
}
const myTenants = async (token) => (await rest("/tenants?select=id,name,unit_id,user_id", { token })).json;
const payRent = async (token, tenantId) => rest("/rpc/a2_pay_rent_due", { method: "POST", token, body: { p_tenant: tenantId } });
const ledger = async (token, tenantId) => (await rest("/rpc/a2_tenant_ledger", { method: "POST", token, body: { p_tenant: tenantId } })).json;

const S = {};
before(async () => {
  assert.equal((await fetch(AUTH + "/health")).status, 200, "Auth server not running (tests/db/e2e-up.sh)");
  // Landlord login (management account) for the landlord checks.
  // The base schema seeds the landlord's auth row directly; recreate it through the Auth server so it can sign in.
  psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
  const r = await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
  assert.ok(r.status < 300 || /already/i.test(JSON.stringify(r.json)), JSON.stringify(r.json));
  psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
});

describe("two tenants on one lease (Unit 1)", () => {
  test("both are invited, accept, set a password and can log in", async () => {
    S.maya = await onboard(T.maya, "maya@test.invalid", "Maya Shared");
    S.noah = await onboard(T.noah, "noah@test.invalid", "Noah Shared");   // record email is "Noah@Test.invalid"
    assert.notEqual(S.maya.userId, S.noah.userId);
    assert.equal(psql(`select count(*) from tenants where unit_id='${UNIT1}' and user_id is not null`), "2");
  });
  test("each sees only their own tenant record", async () => {
    for (const [who, id] of [["maya", T.maya], ["noah", T.noah]]) {
      const rows = await myTenants(S[who].token);
      assert.deepEqual(rows.map(r => r.id), [id], `${who} sees ${JSON.stringify(rows)}`);
    }
  });
  test("both see the same shared $1,500 lease balance", async () => {
    for (const [who, id] of [["maya", T.maya], ["noah", T.noah]]) {
      const r = await payRent(S[who].token, id);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.open_rent_cents, 150000, who);
      assert.equal(r.json.payable_cents, 150000, who);
      const l = await ledger(S[who].token, id);
      assert.equal(l.at(-1).balance_cents, 150000, `${who} ledger`);
    }
  });
  test("one pays: both go to $0 payable while processing; after settling both ledgers show $0", async () => {
    psql(`insert into payments (tenant_id, unit_id, lease_id, amount_cents, platform_fee_cents, status, stripe_payment_intent_id, source, category, origin)
          values ('${T.noah}','${UNIT1}','${LEASE1}',150000,7500,'pending','pi_e2e_u1','ach','Rent','tenant_pay_rent')`);
    for (const [who, id] of [["maya", T.maya], ["noah", T.noah]]) {
      const r = (await payRent(S[who].token, id)).json;
      assert.equal(r.payable_cents, 0, `${who} payable while processing`);
      assert.equal(r.pending_cents, 150000, `${who} pending`);
    }
    psql(`update payments set status='paid', paid_at = now() - interval '1 minute' where stripe_payment_intent_id='pi_e2e_u1'`);
    for (const [who, id] of [["maya", T.maya], ["noah", T.noah]]) {
      const l = await ledger(S[who].token, id);
      assert.equal(l.at(-1).balance_cents, 0, `${who} ledger after settle`);
    }
    const mayaRows = await ledger(S.maya.token, T.maya);
    assert.ok(mayaRows.some(x => x.kind === "payment" && /Paid by Noah Shared/.test(x.description)), "non-payer sees who paid");
  });
  test("a co-tenant cannot claim the other's record", async () => {
    psql(`update tenants set user_id = null where id='${T.maya}'`);          // simulate Maya not yet signed up
    const c = await claim(S.noah.token, T.maya);
    assert.equal(c.ok, false);
    assert.equal(psql(`select coalesce(user_id::text,'none') from tenants where id='${T.maya}'`), "none");
    psql(`update tenants set user_id = '${S.maya.userId}' where id='${T.maya}'`);
  });
  test("an invite sent to the wrong co-tenant's email is refused, not linked", async () => {
    psql(`update tenants set user_id = null, invite_email = null where id='${T.maya}'`);
    // Maya's invite (tenant_id = Maya) mistakenly emailed to Noah: Noah's account must not take Maya's record.
    const r = await http(AUTH, "/admin/generate_link", { method: "POST", token: SERVICE,
      body: { type: "magiclink", email: "noah@test.invalid", redirect_to: `http://localhost:5173/onboarding?tenant_id=${T.maya}` } });
    const { token } = await accept(r.json.action_link);
    const c = await claim(token, T.maya);
    assert.equal(c.ok, false);
    assert.equal(c.reason, "mismatch");
    psql(`update tenants set user_id = '${S.maya.userId}', invite_email = 'maya@test.invalid' where id='${T.maya}'`);
  });
  test("re-sending an invite to a tenant who already has an account falls back to a sign-in link", async () => {
    const { resent } = await invite(T.maya, "maya@test.invalid", "Maya Shared");
    assert.equal(resent, true);
  });
});

describe("three tenants on one lease (Unit 4), signing up at the same time", () => {
  test("all three succeed concurrently and see the same $1,800 lease", async () => {
    const [a, b, c] = await Promise.all([
      onboard(T.ava, "ava@test.invalid", "Ava Three"), onboard(T.ben, "ben@test.invalid", "Ben Three"), onboard(T.cal, "cal@test.invalid", "Cal Three")]);
    S.ava = a;
    for (const [s, id] of [[a, T.ava], [b, T.ben], [c, T.cal]]) {
      assert.deepEqual((await myTenants(s.token)).map(r => r.id), [id]);
      const r = (await payRent(s.token, id)).json;
      assert.equal(r.open_rent_cents, 180000);
    }
  });
});

describe("self sign-up with the property code (no invite) on a shared unit", () => {
  test("the 'Find your unit' lookup returns the tenant's OWN record, never the co-tenant's", async () => {
    psql(`update tenants set user_id = null where id='${T.ben}'`);
    // Fresh account for Ben (as if he signed up himself), confirmed email.
    const u = await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { email: "ben2@test.invalid", password: PASSWORD, email_confirm: true } });
    assert.ok(u.status < 300, JSON.stringify(u.json));
    psql(`update tenants set invite_email = 'ben2@test.invalid' where id='${T.ben}'`);
    const token = await login("ben2@test.invalid");
    // TenantOnboarding.jsx "Find your unit": tenants?unit_id=eq.<unit>&select=id,name,user_id&limit=1
    const r = await rest(`/tenants?unit_id=eq.${UNIT4}&select=id,name,user_id&limit=1`, { token });
    assert.deepEqual(r.json.map(x => x.id), [T.ben], `lookup returned ${JSON.stringify(r.json)}`);
    assert.equal((await claim(token, T.ben)).ok, true);
  });
  test("an account whose email matches no one on the unit finds nothing", async () => {
    const u = await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { email: "stranger@test.invalid", password: PASSWORD, email_confirm: true } });
    assert.ok(u.status < 300);
    const token = await login("stranger@test.invalid");
    const r = await rest(`/tenants?unit_id=eq.${UNIT4}&select=id,name,user_id&limit=1`, { token });
    assert.deepEqual(r.json, []);
  });
});

describe("edge cases the rollout will hit", () => {
  test("a couple sharing ONE email: only one of them can have a login", async () => {
    S.dee = await onboard(T.dee, "couple@test.invalid", "Dee Couple");
    const { link, resent } = await invite(T.eli, "couple@test.invalid", "Eli Couple");
    assert.equal(resent, true, "second invite becomes a sign-in link for the SAME account");
    const { token } = await accept(link);
    const c = await claim(token, T.eli);
    assert.equal(c.ok, false, "one login can't hold two active tenant records");
    assert.equal(psql(`select coalesce(user_id::text,'none') from tenants where id='${T.eli}'`), "none");
  });
  test("a tenant added to a unit AFTER the lease backfill can log in but is not on the shared lease", async () => {
    S.fay = await onboard(T.fay, "fay@test.invalid", "Fay Original");
    S.gus = await onboard(T.gus, "gus@test.invalid", "Gus Added");
    const fay = (await payRent(S.fay.token, T.fay)).json, gus = (await payRent(S.gus.token, T.gus)).json;
    assert.equal(fay.open_rent_cents, 100000);
    assert.equal(gus.open_rent_cents, 0, "Gus sees no rent: he isn't a member of the lease");
    assert.equal(psql(`select count(*) from lease_tenants where tenant_id='${T.gus}'`), "0");
  });
  test("an unverified account cannot claim a record even with the matching email", async () => {
    psql(`update tenants set user_id = null where id='${T.sam}'`);
    const u = await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { email: "sam@test.invalid", password: PASSWORD, email_confirm: false } });
    assert.ok(u.status < 300, JSON.stringify(u.json));
    // GoTrue refuses password login before the email is confirmed; a session minted for the user stands in.
    const token = sign({ sub: u.json.id, role: "authenticated", email: "sam@test.invalid", exp: Math.floor(Date.now() / 1000) + 600 });
    assert.equal((await claim(token, T.sam)).ok, false);
  });
});

describe("isolation between units and roles", () => {
  test("a tenant can't read another unit's tenant, balance or ledger", async () => {
    const t = S.maya.token;
    assert.deepEqual((await rest(`/tenants?id=eq.${T.sam}&select=id`, { token: t })).json, []);
    const due = await payRent(t, T.sam);
    assert.ok(due.status >= 400 && /not authorized/i.test(JSON.stringify(due.json)), JSON.stringify(due.json));
    assert.deepEqual(await ledger(t, T.sam), []);
    assert.deepEqual(await ledger(t, T.ava), []);
  });
  test("a tenant can't read another lease's tenants on a shared unit either", async () => {
    assert.deepEqual((await rest(`/tenants?unit_id=eq.${UNIT4}&select=id`, { token: S.maya.token })).json, []);
  });
  test("the landlord can log in, sees both co-tenants linked, and can never be linked to a tenant record", async () => {
    const token = await login(LANDLORD.email);
    assert.ok(token, "landlord login");
    const rows = (await rest(`/tenants?unit_id=eq.${UNIT1}&select=id,user_id&order=name`, { token })).json;
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => r.user_id), "both co-tenants show as registered");
    assert.equal((await claim(token, T.sam)).reason, "management");
    const direct = await rest(`/tenants?id=eq.${T.sam}`, { method: "PATCH", token, headers: { Prefer: "return=representation" }, body: { user_id: LANDLORD.id } });
    assert.ok(direct.status >= 400, "database refuses linking a tenant record to a management login");
  });
});
