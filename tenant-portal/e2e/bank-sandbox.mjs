// Run from tenant-portal with local Supabase running and port 5173 free.
// Supply LOCAL_ANON and LOCAL_SERVICE for localhost only, plus a matching
// Stripe test-mode BANK_TEST_SECRET and BANK_TEST_PUBLIC. No live keys.
// node e2e/bank-sandbox.mjs defaults to instant setup.
// Set MANUAL=1 for hosted verification or FAIL_SAVE=1 for a retry after verification.
// Fixtures are removed locally. Stripe test-mode records remain for inspection.
import { createClient } from "@supabase/supabase-js";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
if (process.argv.includes("--all")) {
  for (const scenario of ["instant", "manual", "retry"]) {
    console.log("Testing bank setup", scenario);
    execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: "inherit",
      env: {
        ...process.env,
        MANUAL: scenario === "manual" ? "1" : "0",
        FAIL_SAVE: scenario === "retry" ? "1" : "0",
      },
    });
  }
  process.exit(0);
}
const base = "http://127.0.0.1:54321",
  origin = "http://localhost:5173";
const {
  BANK_TEST_SECRET: secret,
  BANK_TEST_PUBLIC: pk,
  LOCAL_ANON: anon,
  LOCAL_SERVICE: service,
} = process.env;
assert(
  /^([rs]k)_test_/.test(secret) && /^pk_test_/.test(pk) && anon && service,
  "Test credentials required",
);
const env = {
  SUPABASE_URL: base,
  SUPABASE_SERVICE_ROLE_KEY: service,
  STRIPE_SECRET_KEY: secret,
};
const deno = { env: { get: (k) => env[k] } };
const source = (path) =>
  stripTypeScriptTypes(
    readFileSync("supabase/functions/" + path + ".ts", "utf8")
      .replace(/^import .+\r?\n/gm, "")
      .replace(/^export /gm, ""),
  );
const security = new Function(
  "createClient",
  "Deno",
  source("_shared/security") +
    "\nreturn {adminClient,corsHeaders,getCaller,json}",
)(createClient, deno);
const admin = security.adminClient();
let failures = 0;
if (process.env.FAIL_SAVE === "1") {
  const rpc = admin.rpc.bind(admin);
  admin.rpc = (name, args) => {
    if (name === "save_verified_tenant_bank" && failures++ === 0)
      return Promise.resolve({ error: { code: "42P10" } });
    return rpc(name, args);
  };
  security.adminClient = () => admin;
}
const read = async (p) => {
  let r = await p;
  if (r.error) throw Error(r.error.message);
  return r.data;
};
let handler, customer;
async function stripe(url, opts = {}) {
  const u = new URL(url);
  assert(
    u.origin === "https://api.stripe.com" &&
      /^\/v1\/(customers|setup_intents|charges|payment_intents)(\/[\w]+)?$/.test(
        u.pathname,
      ),
  );
  if (opts.method === "POST")
    assert(["/v1/setup_intents", "/v1/customers"].includes(u.pathname));
  const r = await fetch(url, {
    ...opts,
    headers: { ...opts.headers, Authorization: "Bearer " + secret },
  });
  const obj = await r.clone().json();
  if (obj.error)
    console.log("Stripe", r.status, obj.error.code, obj.error.param);
  if (obj.object === "customer" || obj.object === "setup_intent")
    assert.equal(obj.livemode, false);
  if (obj.object === "customer") customer = obj.id;
  return r;
}
new Function(
  "serve",
  ...Object.keys(security),
  "Deno",
  "fetch",
  source("create-setup-intent/index"),
)((fn) => (handler = fn), ...Object.values(security), deno, stripe);
const id = crypto.randomUUID(),
  email = "bank-qa-" + id + "@example.com",
  password = crypto.randomUUID() + "Aa9!";
let uid, browser, server;
try {
  const { user } = await read(
    admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: "Test Resident",
        tenant_id: id,
        tenant_setup: { tenantId: id, step: 4 },
      },
    }),
  );
  uid = user.id;
  await read(
    admin
      .from("tenants")
      .insert({
        id,
        user_id: uid,
        name: "Test Resident",
        email,
        autopay_enabled: false,
      }),
  );
  const client = createClient(base, anon, { auth: { persistSession: false } });
  const { session } = await read(
    client.auth.signInWithPassword({ email, password }),
  );
  Object.assign(process.env, {
    VITE_SUPABASE_URL: base,
    VITE_SUPABASE_ANON_KEY: anon,
    VITE_STRIPE_PUBLISHABLE_KEY: pk,
    VERCEL_ENV: "development",
  });
  server = await createServer({
    server: { host: "localhost", port: 5173, strictPort: true, open: false },
    envFile: false,
  });
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) =>
    console.log("browser", e.name, e.message.slice(0, 90)),
  );
  await page.addInitScript((s) => {
    if (location.origin === "http://localhost:5173")
      localStorage.setItem("sb-127-auth-token", JSON.stringify(s));
  }, session);
  await page.route(base + "/functions/v1/**", async (route) => {
    const req = route.request();
    if (!req.url().endsWith("/create-setup-intent")) return route.abort();
    const res = await handler(
      new Request(req.url(), {
        method: req.method(),
        headers: req.headers(),
        body: req.postData(),
      }),
    );
    const body = await res.text();
    console.log("setup", res.status, body && JSON.parse(body).status);
    await route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body,
    });
  });
  await page.goto(origin + "/onboarding?tenant_id=" + id);
  const dump = async () =>
    console.log(
      "Bank setup controls",
      await page.getByRole("button").allTextContents(),
    );
  const pause = (ms) => page.waitForTimeout(ms);
  const linked = page.getByText("Bank account linked", { exact: true });
  await page.getByRole("button", { name: "Connect bank account" }).click();
  const click = async (pattern) => {
    for (let i = 0; i < 55; i++) {
      for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        const el = f.getByText(pattern).first();
        if (await el.isVisible().catch(() => false)) {
          try {
            await el.click({ timeout: 1300 });
            console.log("clicked", String(pattern));
            return;
          } catch {}
        }
      }
      await pause(240);
    }
    await dump();
    throw Error("Missing " + pattern);
  };
  await click(/^Test \(Non-OAuth\)$/);
  if (process.env.MANUAL === "1") {
    await click(/Manually verify instead/);
    await click(/^Autofill$/);
  } else {
    await click(/^Agree and continue$/);
    await click(/^Success$/);
    await click(/^Connect account$/i);
  }
  await click(/^Finish without saving$/i);
  await pause(2000);
  if (
    !(await page
      .getByRole("button", { name: "Authorize bank account" })
      .isVisible())
  )
    await click(/^Done$/i);
  await page.getByRole("button", { name: "Authorize bank account" }).click();
  if (process.env.MANUAL === "1") {
    const verify = page.getByRole("link", {
      name: "Finish verification with Stripe",
    });
    await verify.waitFor({ timeout: 15000 }).catch(async (e) => {
      await dump();
      throw e;
    });
    await page.reload();
    await verify.waitFor();
    const [hosted] = await Promise.all([
      page.waitForEvent("popup"),
      verify.click(),
    ]);
    await hosted.waitForLoadState("domcontentloaded");
    await pause(2200);
    assert.match(await hosted.locator("body").innerText(), /test mode page/i);
    assert.equal(
      (
        await read(
          client
            .from("tenant_payment_methods")
            .select("id")
            .eq("tenant_id", id),
        )
      ).length,
      0,
    );
    const input = hosted.locator('[name="codeControllingInput"]');
    await input.focus();
    // The hosted test form supplies the SM prefix.
    await hosted.keyboard.type("11AA", { delay: 100 });
    await pause(800);
    const button = hosted
      .getByRole("button", { name: /verify|submit|confirm/i })
      .first();
    if (await button.isEnabled({ timeout: 2500 }).catch(() => false))
      await button.click();
    await pause(2500);
    assert.doesNotMatch(
      await hosted.locator("body").innerText(),
      /does not match/i,
    );
    await hosted.close();
    await page.bringToFront();
    await pause(1500);
    if (await verify.isVisible())
      await page
        .getByRole("button", { name: "Check verification status" })
        .click();
  }
  if (process.env.FAIL_SAVE === "1") {
    const retry = page.getByRole("button", {
      name: "Check verification status",
    });
    await retry.waitFor();
    assert.equal(
      (
        await read(
          admin
            .from("tenant_bank_setup_attempts")
            .select("stage")
            .eq("tenant_id", id)
            .single(),
        )
      ).stage,
      "save_failed",
    );
    assert.equal(
      (
        await read(
          client
            .from("tenant_payment_methods")
            .select("id")
            .eq("tenant_id", id),
        )
      ).length,
      0,
    );
    await retry.click();
  }
  await linked.waitFor({ timeout: 15000 }).catch(async (e) => {
    await dump();
    throw e;
  });
  await page.reload();
  await linked.waitFor();
  console.log("Verified linked after reload");
  const saved = await read(
    client
      .from("tenant_payment_methods")
      .select("*")
      .eq("tenant_id", id)
      .eq("status", "active")
      .single(),
  );
  const attempt = await read(
    admin
      .from("tenant_bank_setup_attempts")
      .select("*")
      .eq("tenant_id", id)
      .single(),
  );
  assert.equal(attempt.stage, "saved");
  assert.equal(saved.stripe_customer_id, customer);
  assert.equal(saved.last4, "6789");
  assert(attempt.finalized_at);
  const check = async () =>
    handler(
      new Request(base, {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token },
        body: JSON.stringify({
          action: "status",
          tenant_id: id,
          setup_intent_id: attempt.stripe_setup_intent_id,
        }),
      }),
    );
  for (const res of await Promise.all([check(), check()]))
    assert.equal((await res.json()).method.id, saved.id);
  assert.equal(
    (
      await read(
        client.from("tenant_payment_methods").select("id").eq("tenant_id", id),
      )
    ).length,
    1,
  );
  console.log("One verified method after concurrent retries");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByText("You're all set!", { exact: true }).waitFor();
  console.log("Onboarding reached All set");
} finally {
  await browser?.close();
  await server?.close();
  try {
    if (customer)
      for (const kind of ["charges", "payment_intents"]) {
        const r = await stripe(
          "https://api.stripe.com/v1/" + kind + "?customer=" + customer,
        );
        assert.equal((await r.json()).data.length, 0);
        console.log(kind, 0);
      }
  } finally {
    if (uid) {
      const rows = await read(
        admin.from("tenants").select("autopay_enabled").eq("id", id),
      );
      if (rows.length) assert.equal(rows[0].autopay_enabled, false);
      console.log("autopay off", rows.length);
      for (const table of [
        "tenant_payment_methods",
        "tenant_bank_setup_attempts",
      ])
        await read(admin.from(table).delete().eq("tenant_id", id));
      await read(
        admin.from("tenants").delete().eq("id", id).eq("user_id", uid),
      );
      await read(admin.auth.admin.deleteUser(uid));
    }
  }
}
