// Browser sweep of every tenant and landlord route on the local stack (see cotenant-browser.mjs for setup).
// Vite needs VITE_ALLOW_QA_LANDLORD=1 and the local landlord must use landlord@modus.test (household-browser.mjs sets it).
// Run after tests/db/payment-lifecycle.e2e.mjs (Maya/Noah onboarded, a settled payment, a failed one).
// Per page: uncaught page errors, horizontal overflow at the viewport, a full-page loader still showing,
// and leaked names from the previously signed-in user after switching accounts in the SAME browser.
import { createRequire } from "node:module";
import fs from "node:fs";
const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const APP = "http://localhost:5173", PW = "Correct-Horse-Battery-9";
const TENANT_ROUTES = ["/home", "/pay", "/activity", "/wallet", "/maintenance", "/maintenance/new", "/messages", "/documents", "/bulletin", "/account"];
const LANDLORD_ROUTES = ["/landlord", "/landlord/properties", "/landlord/tenants", "/landlord/maintenance", "/landlord/financials", "/landlord/messages",
  "/landlord/reports", "/landlord/snapshot", "/landlord/budgets", "/landlord/agent", "/landlord/settings", "/landlord/evictions", "/landlord/inspections", "/landlord/applications"];
const FAKE_STRIPE = `window.Stripe=function(){return{elements(){return{create(){},getElement(){},update(){},fetchUpdates(){}}},createToken(){},createPaymentMethod(){},confirmCardPayment(){},registerAppInfo(){},_registerWrapper(){}}};`;
import { LANDLORD, AUTH, SERVICE, http } from "./helpers.mjs";
await http(AUTH, `/admin/users/${LANDLORD.id}`, { method: "PUT", token: SERVICE, body: { email: "landlord@modus.test", email_confirm: true } });
const out = []; const log = (s) => { console.log(s); out.push(s); };
fs.mkdirSync("test-results/e2e", { recursive: true });

async function check(page, route, who, vp, forbidden = []) {
  const errors = []; const onErr = (e) => errors.push(e.message.slice(0, 120)); page.on("pageerror", onErr);
  await page.goto(APP + route); await page.waitForTimeout(1800);
  const r = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth,
    text: document.body.innerText.replace(/\s+/g, " ") }));
  page.off("pageerror", onErr);
  const issues = [];
  if (errors.length) issues.push(`pageerror: ${errors.join(" | ")}`);
  if (r.overflow > 1) issues.push(`horizontal overflow ${r.overflow}px`);
  if (/^\s*(Loading…|Loading\.\.\.)\s*$/.test(r.text) || r.text.length < 40) issues.push(`blank/loader: "${r.text.slice(0, 60)}"`);
  for (const f of forbidden) if (r.text.includes(f)) issues.push(`LEAK: shows "${f}"`);
  if (route === "/home") issues.push(`rent card: ${(r.text.match(/ Rent (.*?) (Report an issue|Recent activity)/) || [])[1] || "?"}`);
  log(`${issues.some((i) => !i.startsWith("rent card")) ? "ISSUE" : "ok   "} ${who} ${vp} ${route} ${issues.join("; ")}`);
  return r;
}
async function login(page, email, landlord = false) {
  await page.goto(APP + (landlord ? "/landlord/login" : "/login"));
  const p = landlord ? "landlord-login" : "tenant-login";
  await page.locator(`#${p}-email`).fill(email); await page.locator(`#${p}-password`).fill(PW); await page.locator(`#${p}-password`).press("Enter");
  await page.waitForURL((u) => (landlord ? /\/landlord/ : /\/home/).test(u.pathname) && !/login/.test(u.pathname), { timeout: 15000 });
}
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const browser = await engine.launch(process.env.CHROMIUM_PATH && engine === chromium ? { executablePath: process.env.CHROMIUM_PATH } : {});
for (const [vp, size] of [["320", { width: 320, height: 640 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 860 }]]) {
  const ctx = await browser.newContext({ viewport: size, isMobile: vp !== "1280", hasTouch: vp !== "1280" });
  await ctx.route(/js\.stripe\.com/, (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE }));
  const page = await ctx.newPage();
  await login(page, "maya@test.invalid");
  for (const r of TENANT_ROUTES) await check(page, r, "maya", vp);
  if (vp === "390") await page.screenshot({ path: `test-results/e2e/sweep-maya-${vp}.png`, fullPage: true });
  // account switch in the same browser: sign out from the app, sign in as the co-tenant
  await page.goto(APP + "/account"); const so = page.getByRole("button", { name: /sign out/i }).first(); if (!(await so.isVisible().catch(() => false))) { await page.getByRole("button", { name: /^(MS|NS|Account|Menu)/ }).first().click().catch(() => {}); } await page.getByRole("button", { name: /sign out/i }).first().click(); await page.waitForURL(/login/);
  await login(page, "noah@test.invalid");
  for (const r of ["/home", "/account", "/wallet"]) await check(page, r, "noah-after-maya", vp, ["Maya", "1111"]);
  // /messages names the household by first name by design ("shared with everyone on your lease (Maya)")
  await check(page, "/messages", "noah-after-maya", vp, ["Maya Shared", "1111"]);
  await ctx.close();
}
const lctx = await browser.newContext({ viewport: { width: 1280, height: 860 } }); await lctx.route(/js\.stripe\.com/, (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE })); const lp = await lctx.newPage();
await login(lp, "landlord@modus.test", true);
for (const r of LANDLORD_ROUTES) await check(lp, r, "landlord", "1280");
await lp.goto(APP + "/landlord"); await lp.waitForTimeout(2500); await lp.screenshot({ path: "test-results/e2e/sweep-landlord-home.png", fullPage: true });
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true }); await m.route(/js\.stripe\.com/, (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE })); const mp = await m.newPage();
await login(mp, "landlord@modus.test", true);
for (const r of ["/landlord", "/landlord/tenants", "/landlord/financials", "/landlord/maintenance"]) await check(mp, r, "landlord", "390");
fs.writeFileSync(`test-results/e2e/sweep-${process.argv[2] || "chromium"}.txt`, out.join("\n"));
await browser.close();
