// Browser workflows for the lease household (STAGED_20261208000000_lease_households), on the local stack.
// Setup: E2E_EXTRA=STAGED_20261208000000_lease_households tests/db/e2e-up.sh; node tests/db/e2e/gateway.mjs &;
// Vite with VITE_SUPABASE_URL=http://127.0.0.1:54321 and VITE_ALLOW_QA_LANDLORD=1 (see cotenant-browser.mjs); then: node tests/db/e2e/household-browser.mjs [webkit]
// Synthetic people only (tests/db/cotenant_fixture.sql). Each step is checked in the UI a person uses; failures are listed at the end.
import { createRequire } from "node:module";
import fs from "node:fs";
import { psql, T, LANDLORD, PASSWORD, AUTH, SERVICE, http, onboard } from "./helpers.mjs";
import { startSmtpSink } from "./smtp-sink.mjs";
const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const APP = "http://localhost:5173";
const FAKE_STRIPE = `window.Stripe=function(){return{elements(){return{create(){},getElement(){},update(){},fetchUpdates(){}}},createToken(){},createPaymentMethod(){},confirmCardPayment(){},registerAppInfo(){},_registerWrapper(){}}};`;
const VP = { "320": { width: 320, height: 640 }, "390": { width: 390, height: 844 }, "1280": { width: 1280, height: 860 } };
const out = [], fails = [];
const ok = (cond, msg) => { const line = `${cond ? "PASS" : "FAIL"} ${msg}`; console.log(line); out.push(line); if (!cond) fails.push(msg); };
fs.mkdirSync("test-results/e2e", { recursive: true });

const smtp = await startSmtpSink(2500);
psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
// LandlordLogin admits only its allow-listed emails; the QA address is admitted when Vite runs with VITE_ALLOW_QA_LANDLORD=1.
const LL_EMAIL = "landlord@modus.test";
await http(AUTH, `/admin/users/${LANDLORD.id}`, { method: "PUT", token: SERVICE, body: { email: LL_EMAIL, email_confirm: true } });
for (const [who, email, name] of [["ava", "ava@test.invalid", "Ava Three"], ["ben", "ben@test.invalid", "Ben Three"], ["cal", "cal@test.invalid", "Cal Three"],
  ["fay", "fay@test.invalid", "Fay Original"], ["gus", "gus@test.invalid", "Gus Added"], ["noah", "noah@test.invalid", "Noah Shared"], ["sam", "sam@test.invalid", "Sam Solo"]]) await onboard(T[who], email, name);

const engine = process.argv[2] === "webkit" ? webkit : chromium;
const browser = await engine.launch(process.env.CHROMIUM_PATH && engine === chromium ? { executablePath: process.env.CHROMIUM_PATH } : {});
async function open(vp) {
  const ctx = await browser.newContext({ viewport: VP[vp], isMobile: vp !== "1280" && engine === chromium, hasTouch: vp !== "1280", acceptDownloads: true });
  await ctx.route(/js\.stripe\.com/, (r) => r.fulfill({ contentType: "application/javascript", body: FAKE_STRIPE }));
  const page = await ctx.newPage(); page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message.slice(0, 120)));
  page.on("dialog", (d) => d.accept());
  return page;
}
async function signIn(page, email, landlord = false, pw = PASSWORD) {
  await page.goto(APP + (landlord ? "/landlord/login" : "/login"));
  const p = landlord ? "landlord-login" : "tenant-login";
  await page.locator(`#${p}-email`).fill(email); await page.locator(`#${p}-password`).fill(pw); await page.locator(`#${p}-password`).press("Enter");
  await page.waitForURL((u) => (landlord ? /\/landlord/ : /\/home/).test(u.pathname) && !/login/.test(u.pathname), { timeout: 15000 });
}
const text = async (page) => (await page.locator("body").innerText()).replace(/\s+/g, " ");
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function goto(page, route, settle = 2000) { await page.goto(APP + route); await page.waitForTimeout(settle); }
async function sendTenant(page, body, to = "management") {
  await page.getByRole("radio", { name: to === "management" ? /Message management/ : /Ask the assistant/ }).click();
  await page.getByLabel("Message to Modus Property Management").fill(body);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText(body).first().waitFor({ timeout: 8000 });
  let n = "0";
  for (let i = 0; i < 25 && n !== "1"; i++) { n = psql(`select count(*) from messages where body = '${body.replace(/'/g, "''")}'`); if (n !== "1") await page.waitForTimeout(200); }
  ok(n === "1", `stored once: "${body}"`);
}

// 0. Management opens the household conversation (the first message of a new household comes from management)
const ll = await open("1280");
await signIn(ll, LL_EMAIL, true);
await goto(ll, "/landlord/messages", 3000);
let lt = await text(ll);
ok(lt.includes("Ava, Ben and Cal"), "landlord inbox shows the household thread 'Ava, Ben and Cal'");
ok(!lt.includes("Ben Three") && !lt.includes("Cal Three"), "no separate thread per co-tenant");
await ll.getByText("Ava, Ben and Cal").first().click(); await ll.waitForTimeout(1500);
const composer = () => ll.getByPlaceholder(/Message the household/);
ok(await composer().isVisible(), "composer addresses the household");
await composer().fill("Welcome to the Modus portal, Unit 4"); await ll.getByRole("button", { name: "Send message" }).last().click();
await ll.getByText("Welcome to the Modus portal, Unit 4").first().waitFor({ timeout: 8000 });

// 1. Three-tenant household conversation at each viewport
for (const vp of ["320", "390", "1280"]) {
  const ava = await open(vp);
  await signIn(ava, "ava@test.invalid");
  await goto(ava, "/messages");
  const t = await text(ava);
  ok(/Messages to management are shared with everyone on your lease/i.test(t) && t.includes("Ben") && t.includes("Cal") && /Questions to the assistant are not shared with your household \(management can still see them\)/.test(t),
    `[${vp}] Ava is told what is shared (management) and what is private (assistant)`);
  ok(t.includes("Welcome to the Modus portal, Unit 4"), `[${vp}] Ava sees management's household message`);
  await sendTenant(ava, `Ava at ${vp}: the hallway light is out`);
  ok(psql(`select count(*) from messages where body = 'Ava at ${vp}: the hallway light is out' and lease_id is not null`) === "1", `[${vp}] sent to management = shared with the lease`);
  if (vp === "390") {
    await sendTenant(ava, "Private question: can I sublet my room?", "assistant");
    ok(psql(`select count(*) from messages where body = 'Private question: can I sublet my room?' and lease_id is null`) === "1", "[390] a question to the assistant is stored private");
    ok((await text(ava)).includes("Not shared with your household"), "[390] Ava's own view labels it not shared with the household");
  }
  ok((await overflow(ava)) <= 1, `[${vp}] /messages has no horizontal overflow`);
  await goto(ava, "/documents");
  ok((await overflow(ava)) <= 1, `[${vp}] /documents has no horizontal overflow`);
  ok(!ava.errors.length, `[${vp}] no page errors for Ava (${ava.errors.join(" | ")})`);
  if (vp === "390") await ava.screenshot({ path: "test-results/e2e/household-ava-messages-390.png" });
  await ava.context().close();
}

// 2. Ben sees Ava's messages with her name; his unread is his own
const ben = await open("390");
await signIn(ben, "ben@test.invalid");
await goto(ben, "/home", 2500);
await goto(ben, "/messages");
let bt = await text(ben);
ok(bt.includes("Ava at 1280: the hallway light is out") && /Ava · your household/.test(bt), "Ben sees Ava's message, labelled with her name");
ok(!bt.includes("can I sublet my room"), "Ben does NOT see Ava's private question to the assistant");
await sendTenant(ben, "Ben: I can let the electrician in");
ok(!ben.errors.length, `no page errors for Ben (${ben.errors.join(" | ")})`);

// 3. Landlord inbox: ONE thread for Ava, Ben and Cal; reply reaches all three
await goto(ll, "/landlord/messages", 3000);
await ll.getByText("Ava, Ben and Cal").first().click(); await ll.waitForTimeout(1500);
lt = await text(ll);
ok(lt.includes("Ava at 320: the hallway light is out") && lt.includes("Ben: I can let the electrician in"), "the household thread holds both tenants' messages");
ok(/Household of 3/.test(lt), "thread header says Household of 3");
ok(lt.includes("can I sublet my room") && /Not shared with the household · Ava only/.test(lt), "management can review Ava's assistant chat, marked as not shared with the household");
const reply = "Management: electrician booked for Thursday 10 AM";
await composer().fill(reply);
await ll.getByRole("button", { name: "Send message" }).last().click();
await ll.getByText(reply).first().waitFor({ timeout: 8000 });
const cal = await open("320");
await signIn(cal, "cal@test.invalid");
await goto(cal, "/messages");
ok((await text(cal)).includes(reply), "Cal (320px) sees management's reply");
await goto(ben, "/messages");
ok((await text(ben)).includes(reply), "Ben sees management's reply");
ok(psql(`select count(*) from messages where body like 'Ava at %'`) === "3", "Ava's three sends are stored (one per viewport)");
ok(psql(`select count(*) from messages where body = '${reply}'`) === "1", "the reply is stored once (not once per tenant)");
const sam = await open("390"); await signIn(sam, "sam@test.invalid"); await goto(sam, "/messages");
ok(!(await text(sam)).includes(reply) && !(await text(sam)).includes("hallway light"), "another household (Sam) sees none of it");

// 4. Landlord lease panel on Unit 6 (Fay; Gus lives there but is not on the lease)
await goto(ll, `/landlord/tenants/${T.fay}`, 2500);
await ll.getByRole("button", { name: "Lease", exact: true }).first().click(); await ll.waitForTimeout(2000);
const panel = ll.locator("[data-lease-household]");
ok(await panel.isVisible(), "lease panel renders on the tenant's Lease tab");
const rentBefore = await panel.locator("[data-lease-rent]").innerText();
await panel.getByLabel("Tenant to add").selectOption({ label: "Gus Added" });
await panel.getByRole("button", { name: "Add to lease" }).click(); await ll.waitForTimeout(2000);
ok(await panel.locator('[data-lease-member="Gus Added"]').isVisible(), "Gus added to Fay's lease");
ok((await panel.locator("[data-lease-rent]").innerText()) === rentBefore, `rent unchanged after adding a co-tenant (${rentBefore})`);
await panel.getByRole("button", { name: "Upload" }).click();
await panel.getByPlaceholder("Executed lease agreement").fill("Unit 6 lease agreement");
await panel.getByLabel("PDF file").setInputFiles({ name: "unit6-lease.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
await panel.getByRole("button", { name: "Upload once" }).click(); await ll.waitForTimeout(2500);
ok(await panel.locator('[data-shared-doc="Unit 6 lease agreement"]').isVisible(), "lease document uploaded once from the panel");
ok(psql(`select count(*) from shared_documents where title='Unit 6 lease agreement'`) === "1" && psql(`select count(*) from storage.objects where name like 'shared/%unit6-lease.pdf'`) === "1", "one document row, one file");

for (const [who, email] of [["fay", "fay@test.invalid"], ["gus", "gus@test.invalid"]]) {
  const p = await open(who === "gus" ? "320" : "390"); await signIn(p, email); await goto(p, "/documents", 2500);
  ok((await text(p)).includes("Unit 6 lease agreement"), `${who} sees the shared lease document`);
  const dl = p.waitForEvent("download", { timeout: 8000 }).catch(() => null);
  await p.getByRole("button", { name: /download/i }).first().click();
  const d = await dl;
  ok(!!d && /\.pdf$/i.test(d.suggestedFilename()), `${who} downloads it (${d ? d.suggestedFilename() : "no download"})`);
  ok((await overflow(p)) <= 1, `${who} /documents no overflow`);
  await p.context().close();
}
const avaDocs = await open("390"); await signIn(avaDocs, "ava@test.invalid"); await goto(avaDocs, "/documents", 2500);
ok(!(await text(avaDocs)).includes("Unit 6 lease agreement"), "another household (Ava) does not see Unit 6's document");
await avaDocs.context().close();

// renew from Dec 1 at $1,100; the earlier lease stays listed
await panel.getByRole("button", { name: "Renew" }).click();
await panel.getByLabel("New start").fill("2026-12-01").catch(async () => { await panel.locator('input[type=date]').first().fill("2026-12-01"); });
await panel.locator("input[inputmode=decimal]").last().fill("1100");
await panel.getByRole("button", { name: "Renew lease" }).click(); await ll.waitForTimeout(2500);
const pt = (await panel.innerText()).replace(/\s+/g, " ");
ok(/\$1,100/.test(pt) && /Earlier leases on this unit \(1\)/.test(pt), "renewed at $1,100; earlier lease listed");
ok(psql(`select count(*) from recurring_charges where lease_id in (select id from leases where unit_id='${psql(`select unit_id from tenants where id='${T.fay}'`)}') and coalesce(end_date,'2999-01-01') > '2026-12-01'`) === "1", "only one live rent schedule after renewal");
// remove Gus; he loses the household's documents
await panel.locator('[data-lease-member="Gus Added"]').getByRole("button", { name: "Remove" }).click(); await ll.waitForTimeout(2000);
ok(!(await panel.locator('[data-lease-member="Gus Added"]').count()), "Gus removed from the lease (confirm dialog accepted)");
const fay2 = await open("390"); await signIn(fay2, "fay@test.invalid"); await goto(fay2, "/documents", 2500);
ok((await text(fay2)).includes("Unit 6 lease agreement"), "after renewal the household still sees the original lease agreement");
await fay2.context().close();
// a document for the renewed lease: Fay sees it; Gus (removed from the renewed lease) does not
psql(`insert into storage.objects (bucket_id, name) values ('lease-documents', 'shared/renewal-addendum.pdf');
      insert into shared_documents (audience, lease_id, title, category, storage_path)
      select 'lease', lease_current_for_tenant('${T.fay}'), 'Renewal addendum 2026', 'renewal', 'shared/renewal-addendum.pdf'`);
const gus2 = await open("390"); await signIn(gus2, "gus@test.invalid"); await goto(gus2, "/documents", 2500);
const g2 = await text(gus2);
ok(!g2.includes("Renewal addendum 2026"), "removed co-tenant does not see the renewed lease's documents");
ok(g2.includes("Unit 6 lease agreement"), "removed co-tenant keeps the lease agreement he was party to (until archived)");
await gus2.context().close();
psql(`update tenants set archived = true where id = '${T.gus}'`);
const gus3 = await open("390");
await signIn(gus3, "gus@test.invalid").catch(() => {});
await goto(gus3, "/documents", 2500);
ok(!(await text(gus3)).includes("Unit 6 lease agreement"), "once archived (moved out) he no longer sees the household's documents");
await gus3.context().close();
ok(!ll.errors.length, `no landlord page errors (${ll.errors.join(" | ")})`);
await ll.screenshot({ path: "test-results/e2e/household-landlord-lease-panel.png", fullPage: true });

// 5. Landlord on a phone: inbox and lease panel fit
const lm = await open("390"); await signIn(lm, LL_EMAIL, true);
await goto(lm, "/landlord/messages", 3000);
ok((await text(lm)).includes("Ava, Ben and Cal") && (await overflow(lm)) <= 1, "landlord inbox at 390px: household thread, no overflow");
await goto(lm, `/landlord/tenants/${T.fay}`, 2500); await lm.getByRole("button", { name: "Lease", exact: true }).first().click(); await lm.waitForTimeout(1500);
ok((await overflow(lm)) <= 1, "lease panel at 390px: no overflow");
await lm.context().close();

// 6. Password reset in the browser (ForgotPassword -> email -> ResetPassword -> sign in)
const np = await open("390");
await goto(np, "/forgot-password", 1000);
await np.getByPlaceholder("you@email.com").fill("noah@test.invalid");
await np.getByPlaceholder("you@email.com").press("Enter"); await np.waitForTimeout(2000);
const link = await smtp.linkFor("noah@test.invalid");
await np.goto(link); await np.waitForURL(/reset-password/, { timeout: 15000 }); await np.waitForTimeout(1500);
await np.getByLabel("New password").fill("Fresh-Horse-Battery-5"); await np.getByLabel("Confirm password").fill("Fresh-Horse-Battery-5");
await np.getByRole("button", { name: /(update|reset|save|set).*password/i }).first().click(); await np.waitForTimeout(2500);
const npText = await text(np);
ok(/updated|success|changed|signed in|home/i.test(npText) || /\/home|\/login/.test(np.url()), `reset page confirms (${np.url().replace(APP, "")})`);
await np.context().close();
const n2 = await open("390");
await signIn(n2, "noah@test.invalid", false, "Fresh-Horse-Battery-5").then(() => ok(true, "Noah signs in with the new password"), () => ok(false, "Noah signs in with the new password"));
await n2.context().close();

await browser.close(); await smtp.close();
fs.writeFileSync(`test-results/e2e/household-${process.argv[2] || "chromium"}.txt`, out.join("\n"));
console.log(`\n${out.length - fails.length}/${out.length} passed`);
process.exit(fails.length ? 1 : 0);
