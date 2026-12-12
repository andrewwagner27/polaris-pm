// The invited tenant's "Your info" and "Emergency contact" steps save through this Edge Function.
// Runs the real function and the real shared getCaller; only Deno's server and the Supabase client are faked.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const strip = (s) => stripTypeScriptTypes(s).replace(/^import .*$/gm, "").replace(/^export /gm, "");
const security = strip(read("../supabase/functions/_shared/security.ts"));
const source = strip(read("../supabase/functions/update-tenant-onboarding/index.ts")).replaceAll("buildCors(", "corsHeaders(").replace("const corsHeaders = corsHeaders(req)", "const cors = corsHeaders(req)").replaceAll("...corsHeaders,", "...cors,").replaceAll("headers: corsHeaders }", "headers: cors }");

function setup() {
  const tenants = { t1: { id: "t1", user_id: "u1" }, t2: { id: "t2", user_id: "u2" } };
  const writes = [];
  const createClient = () => ({
    auth: { getUser: async (tok) => (tok === "tok-u1" ? { data: { user: { id: "u1", email: "a@example.test" } } } : { data: {}, error: { message: "bad" } }) },
    from: (table) => ({
      select: () => ({ eq: (_c, id) => ({ maybeSingle: async () => ({ data: table === "profiles" ? { role: "tenant" } : tenants[id] ?? null }) }) }),
      update: (u) => ({ eq: async (_c, id) => { writes.push([id, u]); return { error: null }; } }),
    }),
  });
  let handler;
  const Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "service" })[k] } };
  new Function("Deno", "createClient", "serve", `${security}\n${source}`)(Deno, createClient, (h) => { handler = h; });
  const call = (token, body) => handler(new Request("http://x", { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));
  return { call, writes };
}

test("an invited tenant can save their own name and phone", async () => {
  const { call, writes } = setup();
  const r = await call("tok-u1", { tenant_id: "t1", name: "Ann", phone: "+12165550101" });
  assert.equal(r.status, 200);
  assert.deepEqual(writes, [["t1", { name: "Ann", phone: "+12165550101" }]]);
});
test("a tenant cannot change another tenant's record", async () => {
  const { call, writes } = setup();
  assert.equal((await call("tok-u1", { tenant_id: "t2", name: "X" })).status, 403);
  assert.equal(writes.length, 0);
});
test("no session, a bad session and the service key are refused", async () => {
  const { call, writes } = setup();
  for (const t of [null, "nope", "service"]) assert.equal((await call(t, { tenant_id: "t1", name: "X" })).status, 401);
  assert.equal(writes.length, 0);
});
