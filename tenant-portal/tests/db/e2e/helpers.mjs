// Shared helpers for the real Auth + PostgREST e2e tests (tests/db/e2e-up.sh). Each call mirrors a request the app makes.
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


export { AUTH, REST, SERVICE, psql, T, UNIT1, UNIT4, LEASE1, LANDLORD, PASSWORD, http, rest, invite, accept, claim, setPassword, login, onboard, myTenants, payRent, ledger, sign };

// Run a real Edge Function under Deno with fake Stripe (tests/db/e2e/edge). DENO_BIN overrides the binary.
import { spawnSync } from "node:child_process";
export function runEdge(fn, { requests, methods = {}, delays = {}, charges = {}, env: extraEnv = {} }) {
  const deno = process.env.DENO_BIN || "deno";
  const dir = new URL("./edge/", import.meta.url).pathname;
  const env = { SUPABASE_URL: process.env.E2E_GATEWAY_URL || "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: SERVICE, STRIPE_SECRET_KEY: "sk_test_e2e_fake", ...extraEnv };
  const r = spawnSync(deno, ["run", "-A", "--quiet", "--no-lock", `--import-map=${dir}import_map.json`, `${dir}run_function.ts`],
    { input: JSON.stringify({ fn, env, methods, delays, charges, requests }), encoding: "utf8", timeout: 120000 });
  if (r.status !== 0) throw new Error(`deno failed: ${r.stderr?.slice(-1500)}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}
