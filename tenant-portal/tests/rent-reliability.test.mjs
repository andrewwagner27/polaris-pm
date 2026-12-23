// Release 3, rent collection and reliability (F-06, F-08, F-09, F-10, F-13, F-15, F-21, F-28, F-31, F-32, F-39, F-43, F-46).
// In-memory fakes only: no network, no Stripe, no database.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sendRentReminders, reminderEmail, missedReminderEmail } from "../api/_lib/rentReminder.js";
import { recordRun, jobProblems } from "../api/_lib/jobRuns.js";
import { compareWithStripe } from "../api/_lib/stripeCompare.js";
import { applySetupEvent, finishOpenBankSetups } from "../supabase/functions/_shared/bank-setup.js";
import { dueDateNote } from "../src/lib/tenantFinancials.js";
import { startingMethodId, addedLabel } from "../src/lib/savedBanks.js";
import { buildDailyRecap } from "../api/_lib/dailyRecap.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
console.error = () => {};

// A table store that understands the few calls these modules make.
function fakeDb({ tables = {}, rpc = {} }) {
  const from = (name) => {
    const rows = (tables[name] ||= []), tests = [];
    const hit = () => rows.filter((r) => tests.every((t) => t(r)));
    const q = {
      select: () => q, eq: (k, v) => (tests.push((r) => r[k] === v), q), is: (k, v) => (tests.push((r) => (r[k] ?? null) === v), q), not: () => q, gte: () => q,
      maybeSingle: async () => ({ data: hit()[0] || null, error: null }), single: async () => ({ data: hit().at(-1), error: null }),
      insert: (r) => { rows.push({ id: rows.length + 1, ...r }); return q; },
      update: (v) => ({ eq: async (k, x) => { rows.filter((r) => r[k] === x).forEach((r) => Object.assign(r, v)); return { error: null }; } }),
      upsert: async ([r]) => { const i = rows.findIndex((x) => x.month === r.month && x.tenant_id === r.tenant_id); if (i < 0) rows.push(r); else rows[i] = r; return { error: null }; },
      then: (ok, no) => Promise.resolve({ data: hit(), error: null }).then(ok, no),
    };
    return q;
  };
  return { from, tables, rpc: async (fn, args) => rpc[fn] ? rpc[fn](args) : { data: null, error: null } };
}

describe("rent reminders on the 5th", () => {
  const now = new Date("2027-01-05T14:00:00Z"), person = (id, over) => ({ id, name: `Pat ${id}`, email: `${id}@example.test`, status: "active", archived: false, units: { unit_number: id.toUpperCase() }, ...over });
  const setup = (over = {}) => {
    const mail = [], state = { mail: "ok", due: {} };
    const db = fakeDb({ tables: { tenants: [person("a"), person("b"), person("gone", { archived: true }), person("c", { email: "none" }), person("d")] },
      rpc: { a2_pay_rent_internal: ({ p_tenant }) => state.noBalance ? { data: null, error: { message: "down" } } : { data: { ledger_active: true, online_available: true, payable_cents: 150000, unconfirmed_cents: p_tenant === "d" ? 150000 : 0, ...state.due }, error: null } } });
    const send = async (m) => { if (state.mail !== "ok") return { ok: false, result: state.mail, error: "refused" }; mail.push(m); return { ok: true, data: { id: `m${mail.length}` } }; };
    return { db, mail, state, run: () => sendRentReminders({ db, send, now, waitMs: 0 }), log: (id) => db.tables.rent_reminder_log?.find((r) => r.tenant_id === id), ...over };
  };
  test("a refused or unconfirmed e-mail is never counted as sent, and a second run reaches only those people", async () => {
    const x = setup();
    for (const how of ["failed", "unconfirmed"]) {
      x.state.mail = how;
      const r = await x.run();
      assert.equal(r.sent.length, 0); assert.deepEqual(r.missed.map((m) => m.unit), ["A", "B", "C"]); assert.equal(x.log("a").status, how);
    }
    x.state.mail = "ok";
    assert.equal((await x.run()).sent.length, 2); assert.equal(x.log("a").status, "sent"); assert.equal(x.log("a").attempts, 3);
    const again = await x.run(); assert.equal(again.sent.length, 0); assert.equal(again.alreadySent, 2); assert.equal(x.mail.length, 2);
  });
  test("a balance that can't be read is reported, not skipped", async () => { const x = setup(); x.state.noBalance = true; const r = await x.run(); assert.equal(r.skipped, 0); assert.equal(r.missed.length, 4); assert.equal(x.log("a").status, "balance_unknown"); });
  test("moved-out tenants and homes whose payment is being confirmed get nothing", async () => { const x = setup(); const r = await x.run(); assert.deepEqual(x.mail.map((m) => m.to), ["a@example.test", "b@example.test"]); assert.equal(r.confirming, 1); });
  test("the owner's list names the unit and the reason; roommates learn it is the home's balance", () => {
    const m = missedReminderEmail([{ name: "<b>Pat</b>", unit: "4", why: "no valid e-mail address" }], "2027-01"); assert.match(m.subject, /1 rent reminder was not delivered/); assert.match(m.html, /Unit 4/); assert.doesNotMatch(m.html, /<b>Pat/);
    assert.match(reminderEmail({ name: "Pat", rentCents: 150000, shared: true }).text, /whole home/); assert.doesNotMatch(reminderEmail({ name: "Pat", rentCents: 150000 }).text, /whole home/);
  });
});

describe("scheduled jobs", () => {
  const res = () => { const o = { code: 200 }; o.status = (c) => (o.code = c, o); o.json = (b) => (o.body = b, o); return o; };
  test("every run is recorded with its real result, and the caller still gets the job's own answer", async () => {
    for (const [handler, ok, code] of [[(q, r) => r.status(200).json({ ok: true, sent: 3 }), true, 200], [(q, r) => r.status(200).json({ ok: false, sent: 0, errors: 2 }), false, 200], [(q, r) => r.status(502).json({ error: "down" }), false, 502], [() => { throw new Error("boom"); }, false, 500]]) {
      const db = fakeDb({}), r = res(); await recordRun(db, "x", handler, {}, r); assert.equal(db.tables.job_runs[0].ok, ok); assert.equal(r.code, code); assert.ok(db.tables.job_runs[0].finished_at);
    }
  });
  test("a database that can't record never stops the job", async () => { const r = res(); await recordRun({ from: () => { throw new Error("down"); } }, "x", (q, s) => s.status(200).json({ ok: true }), {}, r); assert.equal(r.code, 200); });
  test("the morning e-mail names the other jobs that failed or didn't run, after emergencies in the subject", async () => {
    const lines = await jobProblems(fakeDb({ rpc: { scheduled_job_health: () => ({ data: [{ job: "late-rent-reminder", state: "missed", due_at: "2027-01-05T14:00:00Z" }, { job: "daily-recap", state: "failed", due_at: "2027-01-05T12:00:00Z" }], error: null }) } }), "daily-recap");
    assert.deepEqual(lines, ["The rent reminder on the 5th did not run on January 5."]);
    const m = buildDailyRecap({ tickets: [], inspections: [], tenants: [], escalationRows: [], messages: [], olderEscalationRows: [], paymentsPendingStuck: [], paymentsFailed: [], paymentsSettled: [], problems: lines, since: now0, now: new Date(now0) });
    assert.equal(m.allClear, false); assert.match(m.subject, /1 check to look at/); assert.match(m.html, /did not run on January 5/); assert.match(m.text, /CHECK: The rent reminder/);
  });
  const now0 = "2027-01-06T12:00:00Z";
});

describe("Stripe and Modus compared", () => {
  const now = Date.parse("2027-01-06T12:00:00Z"), at = new Date(now - 864e5).toISOString(), pi = (id, over) => ({ id, status: "succeeded", amount: 150000, created: (now - 864e5) / 1000, metadata: { tenant_id: "t" }, ...over });
  const go = (intents, payments, disputes = [], returns = []) => { const calls = []; const fetchImpl = async (u, o = {}) => { calls.push(o.method || "GET"); const p = String(u); return new Response(JSON.stringify({ data: p.includes("/disputes") ? disputes : intents, has_more: false }), { status: 200 }); };
    return compareWithStripe({ db: fakeDb({ tables: { payments, payment_returns: returns } }), secretKey: "sk_test_fake", fetchImpl, now }).then((r) => ({ ...r, calls })); };
  const row = (id, over) => ({ stripe_payment_intent_id: id, amount_cents: 150000, status: "paid", created_at: at, ...over });
  test("nothing to say when they agree, and it only reads", async () => { const r = await go([pi("a")], [row("a")]); assert.deepEqual(r.lines, []); assert.ok(r.calls.every((m) => m === "GET")); });
  test("each difference is named", async () => {
    const r = (await go([pi("a", { amount: 140000 }), pi("b"), pi("c"), pi("d", { status: "canceled" })], [row("a"), row("b", { status: "pending" }), row("d"), row("e")], [{ id: "w", status: "won", amount: 1 }, { id: "l", status: "lost", amount: 88800 }], [{ stripe_dispute_id: "w" }])).lines.join("\n");
    for (const re of [/a is \$1,500\.00 in Modus and \$1,400\.00/, /b .*succeeded at Stripe but is pending/, /not recorded in Modus \(payment c\)/, /d .*did not go through/, /e .*not in this Stripe account/, /decided in your favor/, /took back \$888\.00/]) assert.match(r, re);
  });
  test("a failed comparison is said, never taken for agreement", async () => { const r = await compareWithStripe({ db: fakeDb({}), secretKey: "sk", fetchImpl: async () => new Response("{}", { status: 500 }), now }); assert.match(r.lines[0], /could not be compared/); });
});

describe("a bank verified on Stripe's page", () => {
  const attempt = { stripe_setup_intent_id: "seti_1", tenant_id: "t1", user_id: "u1", stripe_customer_id: "cus_1", finalized_at: null };
  const good = { customer: "cus_1", metadata: { tenant_id: "t1" }, status: "succeeded", mandate: "m", payment_method: { id: "pm_1", type: "us_bank_account", customer: "cus_1", us_bank_account: { bank_name: "Test Bank", last4: "6789" } } };
  const go = (intent, a = attempt) => { const saved = []; const db = fakeDb({ tables: { tenant_bank_setup_attempts: [a] }, rpc: { save_verified_tenant_bank: (x) => (saved.push(x), { data: true, error: null }) } }); return { saved, db, stripeGet: async () => intent }; };
  const event = { data: { object: { id: "seti_1" } } };
  test("is saved from Stripe's message and by the morning job", async () => { let x = go(good); assert.equal((await applySetupEvent(event, x)).state, "saved"); assert.equal(x.saved[0].p_last4, "6789"); x = go(good); assert.equal((await finishOpenBankSetups(x)).saved, 1); });
  test("is ignored once finished, and refused when the person, customer or permission differs", async () => {
    assert.equal((await applySetupEvent(event, go(good, { ...attempt, finalized_at: "x" }))).state, "ignored");
    for (const bad of [{ customer: "cus_2" }, { metadata: { tenant_id: "t2" } }, { mandate: null }]) { const x = go({ ...good, ...bad }); await assert.rejects(applySetupEvent(event, x)); assert.equal(x.saved.length, 0); }
  });
});

describe("what tenants see", () => {
  test("Home shows the unpaid month's own due date, then the late-fee date, then past due", () => {
    const due = (past_due = false) => ({ ledger_active: true, rent_lines: [{ due_date: "2027-02-01" }, { due_date: "2027-01-01", past_due }] });
    assert.equal(dueDateNote(due(), "2026-12-28").text, "January rent is due January 1.");
    assert.match(dueDateNote(due(), "2027-01-01").text, /due today\. Pay by January 5 to avoid a \$50 late fee/);
    assert.match(dueDateNote(due(true), "2027-01-06").text, /past due\. It was due January 1/);
    // A lease with rent due on the 5th: never called late before the 6th.
    const fifth = (d, past = false) => dueDateNote({ ledger_active: true, rent_lines: [{ due_date: "2027-01-05", past_due: past }] }, d);
    assert.deepEqual(["2027-01-01", "2027-01-04", "2027-01-05"].map((d) => fifth(d).state), ["upcoming", "upcoming", "due"]); assert.equal(fifth("2027-01-04").text, "January rent is due January 5.");
    assert.match(fifth("2027-01-05").text, /due today\. Pay by January 5 to avoid a \$50 late fee/); assert.match(fifth("2027-01-06", true).text, /past due\. It was due January 5/);
    assert.equal(dueDateNote({ ledger_active: false, rent_lines: [{ due_date: "2027-01-01" }] }, "2027-01-02"), null);
  });
  test("identical bank entries start on the newest, never merged; different banks still need a choice", () => {
    const m = (id, bank_name, last4, created_at) => ({ stripe_payment_method_id: id, bank_name, last4, created_at }), two = [m("old", "Test", "1111", "2026-12-04T15:00Z"), m("new", "Test", "1111", "2026-12-10T15:00Z")];
    assert.equal(startingMethodId(two), "new"); assert.equal(addedLabel(two[0], two), "Added Dec 4"); assert.equal(addedLabel(two[0], [two[0]]), ""); assert.equal(startingMethodId([two[0], m("x", "Test", "2222", "")]), null);
  });
  test("a failed bank lookup never offers to link a bank", () => { const pay = read("src/RentPaymentScreen.jsx"); assert.match(pay, /if \(methodsFailed && !savedMethods\.length && step === "idle"\)/); assert.match(read("src/Wallet.jsx"), /\{!loadFailed && <>/); });
  test("repairs and messages open before setup is finished; paying doesn't", () => { const app = read("src/App.jsx"), re = new RegExp(app.match(/DURING_SETUP = \/(.+)\/;/)[1]); for (const p of ["/maintenance", "/maintenance/new", "/messages"]) assert.ok(re.test(p), p); for (const p of ["/pay", "/wallet", "/home", "/messagesx", "/account"]) assert.ok(!re.test(p), p); });
  test("a comment that wasn't saved stays in the box; the same ticket sent twice is one ticket", () => { const c = read("src/TenantMaintenanceDetail.jsx"); assert.ok(c.indexOf("setCommentError(\"Your comment") < c.indexOf("notifyLandlordTenantComment({")); assert.match(read("src/MaintenanceRequestForm.jsx"), /error\?\.code === "23505"/); });
  test("one bank payment time everywhere", () => { for (const f of ["src/RentPaymentScreen.jsx", "src/Wallet.jsx", "src/LandlordSettings.jsx", "api/_lib/aiSafety.js", "api/_lib/dailyRecap.js", "supabase/functions/create-payment-intent/index.ts"]) assert.doesNotMatch(read(f), /[23]–[35] business days/, f); });
});
