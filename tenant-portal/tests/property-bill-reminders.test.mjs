// Insurance and property tax reminders from the morning job. The database is faked; sends are recorded, not sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remindersFor, sendPropertyBillReminders, daysBetween } from "../api/_lib/propertyBillReminders.js";

const NOW = new Date("2026-12-22T17:00:00Z");   // Dec 22 in New York
const bill = (o) => ({ id: o.id || "b1", kind: "insurance", name: "Building insurance", provider: "Acme Mutual", amount_cents: 240000, next_due: "2027-06-01", coverage_ends: null, properties: { name: "Clifton Manor" }, ...o });

function fakeDb(bills, { missing = false, failClaim = false, textsOff = false } = {}) {
  const sent = new Set(), deleted = [], texts = [];
  const db = {
    sent, deleted, texts,
    rpc: async (fn, args) => { texts.push([fn, args.p_event]); return textsOff ? { data: null, error: { code: "PGRST202", message: "not found" } } : { data: true, error: null }; },
    from(table) {
      if (table === "property_bills") {
        const q = { select: () => q, is: () => q, then: (res) => res(missing ? { data: null, error: { code: "42P01", message: "relation does not exist" } } : { data: bills, error: null }) };
        return q;
      }
      return {
        upsert(row) {
          const k = `${row.bill_id}|${row.due_date}|${row.stage}`;
          const fresh = !sent.has(k); if (fresh && !failClaim) sent.add(k);
          return { select: async () => (failClaim ? { data: null, error: { message: "down" } } : { data: fresh ? [row] : [], error: null }) };
        },
        delete() { const f = []; const q = { eq: (c, v) => { f.push(v); if (f.length === 3) { sent.delete(f.join("|")); deleted.push(f.join("|")); } return q; }, then: (r) => r({ error: null }) }; return q; },
      };
    },
  };
  return db;
}
const mailer = (ok = true) => { const calls = []; const send = async (m) => { calls.push(m); return { ok }; }; send.calls = calls; return send; };

test("which reminder a bill gets", () => {
  const today = "2026-12-22";
  assert.deepEqual(remindersFor(bill({ next_due: "2027-01-21" }), today).map((r) => r.stage), ["due_30"]);
  assert.deepEqual(remindersFor(bill({ next_due: "2027-01-07" }), today).map((r) => [r.stage, r.days]), [["due_30", 16]]);
  assert.deepEqual(remindersFor(bill({ next_due: "2027-01-06" }), today).map((r) => [r.stage, r.days]), [["due_15", 15]]);
  assert.deepEqual(remindersFor(bill({ next_due: "2026-12-30" }), today).map((r) => [r.stage, r.days]), [["due_15", 8]]);
  assert.deepEqual(remindersFor(bill({ next_due: "2027-01-22" }), today), [], "31 days out: nothing yet");
  assert.deepEqual(remindersFor(bill({ next_due: "2026-12-29" }), today).map((r) => [r.stage, r.days]), [["due_7", 7]]);
  assert.deepEqual(remindersFor(bill({ next_due: "2026-12-22" }), today).map((r) => [r.stage, r.days]), [["due_7", 0]]);
  assert.deepEqual(remindersFor(bill({ next_due: "2026-12-20" }), today).map((r) => r.stage), ["overdue"]);
  assert.deepEqual(remindersFor(bill({ coverage_ends: "2027-01-10" }), today).map((r) => r.stage), ["coverage_30"]);
  assert.deepEqual(remindersFor(bill({ coverage_ends: "2027-01-05" }), today).map((r) => r.stage), ["coverage_15"]);
  assert.deepEqual(remindersFor(bill({ coverage_ends: "2026-12-25" }), today).map((r) => r.stage), ["coverage_7"]);
  assert.deepEqual(remindersFor(bill({ kind: "property_tax", coverage_ends: "2026-12-25" }), today), [], "coverage only applies to insurance");
  assert.equal(daysBetween("2026-12-22", "2027-01-01"), 10);
});

test("one e-mail lists everything due, most urgent first, with a link; each reminder is sent once", async () => {
  const db = fakeDb([bill({ id: "a", next_due: "2027-01-15" }), bill({ id: "b", kind: "property_tax", name: "County tax", provider: "Essex County", next_due: "2026-12-20" }), bill({ id: "c", next_due: "2027-09-01" })]);
  const send = mailer();
  const r = await sendPropertyBillReminders({ db, send, to: ["owner@test.invalid"], now: NOW });
  assert.equal(r.status, "sent"); assert.equal(r.count, 2);
  assert.equal(send.calls.length, 1);
  const m = send.calls[0];
  assert.match(m.subject, /Due soon: 2 insurance or property tax items/);
  assert.match(m.text, /^Property tax overdue: Clifton Manor: County tax \(Essex County\) \$2,400\.00 was due Dec 20, 2026/);
  assert.equal(r.texted, true);
  assert.deepEqual(db.texts, [["modus_owner_bill_alert", "property-bills/2026-12-22"]], "one text, after the e-mail");
  assert.match(m.text, /Insurance due in 24 days: Clifton Manor: Building insurance \(Acme Mutual\) \$2,400\.00, due Jan 15, 2027/);
  assert.match(m.html, /href="https:\/\/www\.getmodusam\.com\/landlord\/bills"/);
  const again = await sendPropertyBillReminders({ db, send, to: ["owner@test.invalid"], now: new Date("2026-12-23T17:00:00Z") });
  assert.equal(again.status, "nothing_due"); assert.equal(send.calls.length, 1, "the next morning sends nothing new");
  assert.equal(db.texts.length, 1, "and texts nothing new");
});

test("a failed e-mail releases its reminders so the next morning tries again", async () => {
  const db = fakeDb([bill({ next_due: "2026-12-25" })]);
  const r = await sendPropertyBillReminders({ db, send: mailer(false), to: ["owner@test.invalid"], now: NOW });
  assert.equal(r.status, "failed"); assert.equal(db.deleted.length, 1); assert.equal(db.sent.size, 0);
  assert.equal(db.texts.length, 0, "no text when the e-mail failed: tomorrow sends both");
  const send = mailer();
  assert.equal((await sendPropertyBillReminders({ db, send, to: ["owner@test.invalid"], now: NOW })).status, "sent");
});

test("before the migration, or with nothing due, nothing is sent and nothing throws", async () => {
  const send = mailer();
  assert.equal((await sendPropertyBillReminders({ db: fakeDb([], { missing: true }), send, to: ["x@test.invalid"], now: NOW })).status, "not_installed");
  assert.equal((await sendPropertyBillReminders({ db: fakeDb([bill({})]), send, to: ["x@test.invalid"], now: NOW })).status, "nothing_due");
  assert.equal((await sendPropertyBillReminders({ db: fakeDb([bill({ next_due: "2026-12-25" })], { failClaim: true }), send, to: ["x@test.invalid"], now: NOW })).status, "nothing_due");
  assert.equal(send.calls.length, 0);
});

test("before the text migration, the e-mail still goes out and nothing throws", async () => {
  const db = fakeDb([bill({ next_due: "2026-12-25" })], { textsOff: true });
  const r = await sendPropertyBillReminders({ db, send: mailer(), to: ["owner@test.invalid"], now: NOW });
  assert.equal(r.status, "sent"); assert.equal(r.texted, false);
});

test("the morning job runs the reminders after rent and late fees", () => {
  const cron = readFileSync(new URL("../api/cron.js", import.meta.url), "utf8");
  const a = cron.indexOf("assessLateFees({"), b = cron.indexOf("sendPropertyBillReminders({");
  assert.ok(a > 0 && b > a);
});
