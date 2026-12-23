// Release 4: pay window and amount entry, owner profile and password, text sizes, protection headers.
import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const pay = read("src/RentPaymentScreen.jsx"), settings = read("src/LandlordSettings.jsx");
const money = (c) => `$${(c / 100).toFixed(2)}`;
const amountProblem = new Function("money", pay.match(/const STRIPE_MINIMUM_CENTS[\s\S]+?\n}\n/)[0] + "return amountProblem;")(money);
const ask = (typed, due) => amountProblem(typed, /^\d+(\.\d{1,2})?$/.test(typed.trim()) ? Math.round(parseFloat(typed) * 100) : 0, due);

test("the amount box says why an amount can't be paid", () => {
  for (const ok of ["1345.00", "1345", "500.5", "0.50"]) assert.equal(ask(ok, 134500), "", ok);
  for (const [typed, re] of [["", /Enter the amount/], ["1e3", /valid dollar amount/], ["12.345", /valid dollar amount/], ["0", /greater than \$0/], ["1,5", /valid dollar amount/], ["1,345", /valid dollar amount/], ["1345.01", /cannot exceed/], ["0.49", /at least \$0\.50/], ["1344.75", /leave at least \$0\.50/]]) assert.match(ask(typed, 134500), re, typed);
});
test("an empty amount never offers to pay the full balance", () => { assert.doesNotMatch(pay, /amountCents \|\| payableCents/); assert.match(pay, /problem \? "Enter an amount to pay"/); });
test("the pay window keeps the keyboard inside and closes with Escape", () => {
  assert.match(pay, /const box = useDialog\(onCancel\)/); const d = read("src/ui/useDialog.js");
  for (const re of [/e\.key === "Escape"/, /e\.key !== "Tab"/, /before\?\.isConnected/]) assert.match(d, re);
});
test("white text on every gold pay button", () => assert.doesNotMatch(pay, /background:C\.gold,[^}]*color:C\.text\b/));
test("owner Settings holds no made-up details and saves through the database", () => {
  assert.doesNotMatch(settings, /555\) 010|Columbus, OH", ein|useState\(\{ firstName/); assert.match(settings, /rpc\("save_my_owner_profile"/);
  assert.ok(settings.indexOf("signInWithPassword({ email: user.email, password: pwForm.current })") < settings.indexOf("updateUser({ password: pwForm.newPw })"), "the current password is checked first");
});
test("the owner's e-mail, which routes rent, can't be changed by the new function", () => {
  const sql = read("supabase/migrations/STAGED_20261227000000_owner_profile.sql"); assert.match(sql, /set name = trim\(p_name\), phone = nullif/); assert.doesNotMatch(sql, /set[^;]*email =/); assert.match(sql, /from public, anon/);
});
test("every page is sent with the basic protection headers", () => {
  const h = JSON.parse(read("vercel.json")).headers.find((x) => x.source === "/(.*)").headers; const v = Object.fromEntries(h.map((x) => [x.key, x.value]));
  assert.deepEqual(v, { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin" });
});
test("tenant screens have no text under 12px", () => { for (const f of ["RentPaymentScreen", "Wallet", "TenantLayout", "AccountScreen", "MaintenanceRequestForm", "TenantMaintenanceDetail", "MessagingScreen", "DocumentsScreen"]) assert.doesNotMatch(read(`src/${f}.jsx`), /fontSize: ?(8|9|10|11)[ ,}]/, f); });
test("turning a phone keeps the page: both layouts hold it in the same keyed place", () => {
  const s = read("src/TenantLayout.jsx"); assert.equal(s.match(/<div key="page"/g).length, 2); assert.match(s, /\{null\}\{children\}<\/div>/); assert.match(s, /<div key="page" className="m-fit-col"[^>]*>\{notice && [^\n]+\}\{children\}<\/div>/);
});
