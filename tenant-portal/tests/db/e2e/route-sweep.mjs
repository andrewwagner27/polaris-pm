// Opens every landlord page and the main tenant pages on the local stack and records what breaks: page errors and
// every database request that fails (HTTP 4xx/5xx from the local gateway). Synthetic people only; never production.
// Setup: the full migration chain on the local stack, node tests/db/e2e/gateway.mjs &, Vite on :5173 with
// VITE_ALLOW_QA_LANDLORD=1. Run: node tests/db/e2e/route-sweep.mjs
import { createRequire } from "node:module";
import { psql, T, LANDLORD, PASSWORD, AUTH, SERVICE, http, onboard } from "./helpers.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const APP = "http://localhost:5173";
const FAKE_STRIPE = `window.Stripe=function(){return{elements(){return{create(){},getElement(){},update(){},fetchUpdates(){}}},createToken(){},createPaymentMethod(){},confirmCardPayment(){},registerAppInfo(){},_registerWrapper(){}}};`;

psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
await http(AUTH, `/admin/users/${LANDLORD.id}`, { method: "PUT", token: SERVICE, body: { email: "landlord@modus.test", email_confirm: true } });
psql(`update landlords set auth_user_id = '${LANDLORD.id}' where id = (select id from landlords order by id limit 1)`);
for (const [who, email, name] of [["ava", "ava@test.invalid", "Ava Three"], ["sam", "sam@test.invalid", "Sam Solo"]]) await onboard(T[who], email, name).catch(() => {});   // already set up on a re-run

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const problems = [];
async function session(label, loginPath, prefix, email) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.route(/js\.stripe\.com/, (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE }));
  const page = await ctx.newPage();
  let route = "login";
  page.on("pageerror", (e) => problems.push(`${label} ${route}: page error: ${e.message.slice(0, 160)}`));
  page.on("response", async (r) => {
    const u = r.url();
    if (!u.startsWith("http://127.0.0.1:54321/") || r.status() < 400) return;
    let body = ""; try { body = (await r.text()).slice(0, 200); } catch {}
    problems.push(`${label} ${route}: ${r.request().method()} ${u.replace("http://127.0.0.1:54321", "").slice(0, 110)} -> ${r.status()} ${body}`);
  });
  await page.goto(APP + loginPath);
  await page.locator(`#${prefix}-email`).fill(email); await page.locator(`#${prefix}-password`).fill(PASSWORD); await page.locator(`#${prefix}-password`).press("Enter");
  await page.waitForURL((u) => !/login/.test(u.pathname), { timeout: 15000 });
  return { page, go: async (r) => { route = r; await page.goto(APP + r); await page.waitForTimeout(2500); return (await page.locator("body").innerText()).replace(/\s+/g, " "); } };
}

const ll = await session("landlord", "/landlord/login", "landlord-login", "landlord@modus.test");
for (const r of ["/landlord", "/landlord/properties", "/landlord/tenants", `/landlord/tenants/${T.ava}`, "/landlord/leasing", "/landlord/maintenance",
  "/landlord/financials", `/landlord/financials/${T.ava}`, "/landlord/messages", "/landlord/reports", "/landlord/snapshot", "/landlord/settings",
  "/landlord/evictions", "/landlord/agent"]) {
  const t = await ll.go(r);
  if (/something went wrong|failed to load|error loading|does not exist/i.test(t)) problems.push(`landlord ${r}: error text on screen: ${t.match(/.{0,80}(something went wrong|failed to load|error loading|does not exist).{0,80}/i)[0]}`);
  console.log(`visited ${r}`);
}
const tn = await session("tenant", "/login", "tenant-login", "ava@test.invalid");
for (const r of ["/home", "/pay", "/activity", "/wallet", "/maintenance", "/messages", "/documents", "/account"]) {
  const t = await tn.go(r);
  if (/something went wrong|failed to load|does not exist/i.test(t)) problems.push(`tenant ${r}: error text on screen`);
  console.log(`visited ${r}`);
}
await browser.close();
console.log(`\n${problems.length} problem(s)`); for (const p of problems) console.log(" - " + p);
