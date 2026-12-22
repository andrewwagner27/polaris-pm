// One sign-in form: the account's role decides where a person lands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/lib/signIn.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
// The module imports the browser client, so the logic runs here with a stand-in.
function load({ role = "tenant", user = { id: "u1", user_metadata: {} }, authError = null, roleError = null, session = null } = {}) {
  const calls = [];
  const supabase = {
    auth: {
      signInWithPassword: async (c) => { calls.push(["in", c.email]); return authError ? { data: {}, error: authError } : { data: { user }, error: null }; },
      signOut: async () => { calls.push(["out"]); },
      getSession: async () => ({ data: { session } }),
    },
    from: () => ({ select: () => ({ eq: (_, id) => ({ maybeSingle: async () => { calls.push(["role", id]); return { data: roleError || role === null ? null : { role }, error: roleError }; } }) }) }),
  };
  const body = src.replace(/^import .*$/gm, "").replace(/^export /gm, "");
  return { calls, ...new Function("supabase", "clearTenantCache", body + "\nreturn { homeFor, signIn, currentHome };")(supabase, () => calls.push(["clear"])) };
}

test("owner, manager and resident each land in their own portal", async () => {
  for (const [role, to] of [["landlord", "/landlord"], ["manager", "/manager"], ["tenant", "/home"], [null, "/home"]]) {
    const s = load({ role });
    assert.deepEqual(await s.signIn(" a@b.test ", "pw"), { to });
    assert.deepEqual(s.calls, [["clear"], ["in", "a@b.test"], ["role", "u1"]]);
  }
});

test("what an account says about itself never opens the owner or manager portal", () => {
  const { homeFor } = load();
  assert.equal(homeFor("tenant", { user_metadata: { role: "landlord" } }), "/home");
});

test("an invited resident who hasn't finished goes back to setup", () => {
  const { homeFor } = load();
  assert.equal(homeFor("tenant", { user_metadata: { invited: true, tenant_id: "t 1" } }), "/onboarding?tenant_id=t%201");
  assert.equal(homeFor("tenant", { user_metadata: { invited: true } }), "/onboarding");
  assert.equal(homeFor("tenant", { user_metadata: { invited: true, tenant_id: "t1", onboarding_complete: true } }), "/home");
});

test("a wrong password explains itself; an unreadable role signs out instead of guessing", async () => {
  assert.match((await load({ authError: { message: "Invalid login credentials" } }).signIn("a@b.test", "x")).error, /don't match/);
  const s = load({ roleError: { message: "down" } });
  assert.match((await s.signIn("a@b.test", "x")).error, /try again/);
  assert.deepEqual(s.calls.at(-1), ["out"]);
});

test("someone already signed in goes straight in; otherwise the form stays", async () => {
  assert.equal(await load().currentHome(), null);
  assert.equal(await load({ session: { user: { id: "u1", user_metadata: {} } }, role: "landlord" }).currentHome(), "/landlord");
  assert.equal(await load({ session: { user: { id: "u1", user_metadata: {} } }, roleError: { message: "down" } }).currentHome(), null);
});

test("Sign out in Settings really signs out", () => {
  const settings = readFileSync(new URL("../src/LandlordSettings.jsx", import.meta.url), "utf8");
  assert.match(settings, /await supabase\.auth\.signOut\(\); navigate\("\/login"\); \}\}>Sign out/);
});
