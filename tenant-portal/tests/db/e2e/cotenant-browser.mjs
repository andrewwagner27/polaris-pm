import { createRequire } from "node:module"; const { chromium, devices } = createRequire(import.meta.url)("playwright");
import fs from "node:fs";
import { SERVICE } from "./keys.mjs";
fs.mkdirSync("test-results/e2e", { recursive: true });
const APP = "http://localhost:5173";
// Stand-in for js.stripe.com (offline): micro-deposit branch, so no card/bank data is involved.
const FAKE_STRIPE = `window.Stripe=function(){return{elements(){return{create(){},getElement(){},update(){},fetchUpdates(){}}},createToken(){},createPaymentMethod(){},confirmCardPayment(){},
 registerAppInfo(){},_registerWrapper(){},collectBankAccountForSetup:async()=>({setupIntent:{status:"processing"}}),confirmUsBankAccountSetup:async()=>({})}};window.Stripe.version=3;`;
async function invite(t) {   // what invite-tenant does: generateLink "invite" with tenant metadata
  const r = await fetch("http://127.0.0.1:9999/admin/generate_link", { method: "POST", headers: { Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "invite", email: t.email, data: { full_name: t.name, tenant_id: t.id, invited: true }, redirect_to: `${APP}/onboarding?tenant_id=${t.id}` }) });
  const j = await r.json(); if (!j.action_link) throw new Error("invite failed " + JSON.stringify(j)); return j.action_link;
}
const results = [];
// Run: tests/db/e2e-up.sh, then `node tests/db/e2e/gateway.mjs &`, then Vite with VITE_SUPABASE_URL=http://127.0.0.1:54321
// VITE_SUPABASE_ANON_KEY=$(node tests/db/e2e/keys.mjs | cut -d= -f2) VITE_STRIPE_PUBLISHABLE_KEY=pk_test_e2eFake, then
// node tests/db/e2e/cotenant-browser.mjs [mobile]. Two co-tenants on one lease onboard at the same time in separate browsers.
const log = (who, msg) => { console.log(`[${who}] ${msg}`); results.push(`[${who}] ${msg}`); };
async function newCtx(browser, mobile) {
  const ctx = await browser.newContext(mobile ? { ...devices["iPhone 13"] } : { viewport: { width: 1280, height: 860 } });
  await ctx.route(/js\.stripe\.com/, r => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE }));
  return ctx;
}
async function homeSummary(page) {
  await page.waitForURL(/\/home/, { timeout: 15000 });
  await page.waitForTimeout(2500);
  const txt = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  const money = [...new Set(txt.match(/\$[\d,]+(\.\d\d)?/g) || [])];
  const rent = (txt.match(/ Rent (.*?) (Report an issue|Recent activity)/) || [])[1] || "(rent card not found)";
  return { money, rent, snippet: txt.slice(0, 400) };
}
async function onboard(browser, t, mobile) {
  const who = t.name.split(" ")[0] + (mobile ? "/mobile" : "/desktop");
  const ctx = await newCtx(browser, mobile); const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => { if (r.url().includes("54321") && r.status() >= 400) errors.push(`${r.status()} ${r.request().method()} ${r.url().replace(/\?.*/, "")}`); });
  await page.goto(await invite(t));
  await page.getByText("Your info").first().waitFor({ timeout: 15000 });
  const tag = `${t.id.slice(-3)}-${mobile ? "m" : "d"}`;
  await page.screenshot({ path: `test-results/e2e/${tag}-1-info.png` });
  await page.locator("#setup-name").fill(t.name); await page.locator("#setup-phone").fill(t.phone);
  await page.getByRole("button", { name: /Continue/ }).click();
  await page.waitForTimeout(3000); if (!(await page.getByPlaceholder("At least 8 characters").isVisible())) { await page.screenshot({ path: `test-results/e2e/${tag}-ERR.png` }); console.log(who, "STUCK:", (await page.locator("body").innerText()).replace(/\s+/g," ").slice(0,600), errors); }
  await page.getByPlaceholder("At least 8 characters").waitFor();
  await page.getByPlaceholder("At least 8 characters").fill(t.pw); await page.getByPlaceholder("Repeat your password").fill(t.pw);
  await page.getByRole("button", { name: /Set password/ }).click();
  await page.getByText(/Your unit/).first().waitFor();
  await page.waitForTimeout(1500);
  const unitTxt = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  log(who, "Your unit step shows: " + (unitTxt.match(/Test Manor[^.]{0,80}/)?.[0] || "(property not shown) " + unitTxt.slice(0, 200)));
  await page.screenshot({ path: `test-results/e2e/${tag}-2-unit.png` });
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByPlaceholder("Jane Rodriguez").waitFor();
  await page.getByPlaceholder("Jane Rodriguez").fill("Pat Contact"); await page.getByPlaceholder("(614) 555-0100").fill("(614) 555-0100");
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByRole("button", { name: /Connect bank account/ }).click();
  await page.getByText("Bank account linked").waitFor();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await page.getByText("You're all set!").waitFor();
  await page.screenshot({ path: `test-results/e2e/${tag}-3-allset.png` });
  await page.getByRole("button", { name: /Go to my portal/ }).click();
  const h1 = await homeSummary(page);
  log(who, "after onboarding -> /home, rent card: " + h1.rent);
  await page.screenshot({ path: `test-results/e2e/${tag}-4-home.png`, fullPage: true });
  await ctx.close();                                         // sign out = drop the browser session entirely
  // fresh browser, normal login
  const ctx2 = await newCtx(browser, mobile); const p2 = await ctx2.newPage();
  p2.on("pageerror", e => errors.push(e.message));
  await p2.goto(APP + "/login");
  await p2.locator("#tenant-login-email").fill(t.email.toUpperCase() === t.email ? t.email : t.email); await p2.locator("#tenant-login-password").fill(t.pw);
  await p2.locator("#tenant-login-password").press("Enter");
  const h2 = await homeSummary(p2);
  log(who, "re-login -> /home, rent card: " + h2.rent);
  if (!/\$1,500\.00/.test(h2.rent) || /unavailable/i.test(h2.rent)) { process.exitCode = 1; log(who, "FAIL: Home rent card does not show the shared $1,500.00"); }
  await p2.screenshot({ path: `test-results/e2e/${tag}-5-relogin.png`, fullPage: true });
  log(who, "errors: " + (errors.filter(e => !/Stripe|503/.test(e)).join(" | ") || "none") + (errors.some(e => /503/.test(e)) ? "  (503s = Edge Functions not run locally)" : ""));
  return { ctx2, p2 };
}
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const maya = { id: "00000000-0000-0000-0000-000000000b11", name: "Maya Shared", email: "maya@test.invalid", phone: "(614) 555-0111", pw: "Maya-pass-2026" };
const noah = { id: "00000000-0000-0000-0000-000000000b12", name: "Noah Shared", email: "Noah@Test.invalid", phone: "(614) 555-0112", pw: "Noah-pass-2026" };
const mobile = process.argv[2] === "mobile";
const [a, b] = await Promise.all([onboard(browser, maya, mobile), onboard(browser, noah, mobile)]);   // simultaneously
// both still logged in at once: reload each and confirm each sees their own name
for (const [t, s] of [[maya, a], [noah, b]]) { await s.p2.reload(); await s.p2.waitForTimeout(2000);
  const txt = await s.p2.locator("body").innerText(); log(t.name, `still signed in alongside co-tenant; page greets: ${/Maya/.test(txt) ? "Maya " : ""}${/Noah/.test(txt) ? "Noah" : ""}`); }
fs.writeFileSync(`test-results/e2e/results-${mobile ? "mobile" : "desktop"}.txt`, results.join("\n"));
await browser.close();
