// tests/db/lease-households.e2e.mjs — the lease as the household, on the real stack.
// Run: E2E_EXTRA=STAGED_20261208000000_lease_households tests/db/e2e-up.sh
//      node tests/db/e2e/gateway.mjs &   (for the Edge Function step)   DENO_BIN=... node --test tests/db/lease-households.e2e.mjs
// Every request is made with the person's own JWT through PostgREST (RLS applies), exactly like the app.
// Households (tests/db/cotenant_fixture.sql): Unit 2 Sam (1 tenant), Unit 1 Maya+Noah (2), Unit 4 Ava+Ben+Cal (3),
// Unit 6 Fay (+ Gus in the unit but not on the lease), Unit 8 Zed (former, archived) / Yan (current household).
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { psql, T, LANDLORD, PASSWORD, AUTH, SERVICE, http, rest, onboard, login, runEdge } from "./e2e/helpers.mjs";
import { startSmtpSink } from "./e2e/smtp-sink.mjs";

const L = { u1: "00000000-0000-0000-0000-000000000c01", u2: "00000000-0000-0000-0000-000000000c02", u4: "00000000-0000-0000-0000-000000000c04",
  u6: "00000000-0000-0000-0000-000000000c06", u8old: "00000000-0000-0000-0000-0000000008a0", u8: "00000000-0000-0000-0000-0000000008b0" };
const UNIT = { u2: "00000000-0000-0000-0000-000000000002", u6: "00000000-0000-0000-0000-000000000006" };
const PROPERTY = "00000000-0000-0000-0000-0000000000d1";
const ZED = "00000000-0000-0000-0000-000000000b81", YAN = "00000000-0000-0000-0000-000000000b82";
const S = {};
let smtp;
const rpc = (fn, token, body = {}) => rest(`/rpc/${fn}`, { method: "POST", token, body });
// MessagingScreen.jsx insert, request for request. "Message management" (default here) sends the tenant's current
// lease id to ask for the household conversation; "Ask the assistant" ({ private: true }) sends none.
const say = async (who, body, { private: priv = false } = {}) => {
  const tenantId = T[who] ?? S[who].tenantId;
  const lease = priv ? null : (await rpc("my_current_lease", S[who].token, { p_tenant: tenantId })).json;
  const r = await rest("/messages", { method: "POST", token: S[who].token, headers: { Prefer: "return=representation" },
    body: { sender_id: S[who].userId, recipient_id: LANDLORD.id, tenant_id: tenantId, body, ...(lease ? { lease_id: lease } : {}) } });
  assert.equal(r.status, 201, `${who} could not send: ${JSON.stringify(r.json)}`);
  return r.json[0];
};
const thread = async (who) => (await rest("/messages?select=id,body,lease_id,sender_id,tenant_id&order=created_at", { token: S[who].token })).json;
const bodies = async (who) => (await thread(who)).map((m) => m.body);
const unread = async (who) => (await rpc("my_unread_message_count", S[who].token)).json;

before(async () => {
  smtp = await startSmtpSink(2500);
  psql(`delete from auth.users where id = '${LANDLORD.id}' and encrypted_password is null`);
  await http(AUTH, "/admin/users", { method: "POST", token: SERVICE, body: { id: LANDLORD.id, email: LANDLORD.email, password: PASSWORD, email_confirm: true } });
  psql(`update profiles set role = 'landlord' where id = '${LANDLORD.id}'`);
  S.landlord = { token: await login(LANDLORD.email), userId: LANDLORD.id };
  for (const [who, email, name] of [["sam", "sam@test.invalid", "Sam Solo"], ["maya", "maya@test.invalid", "Maya Shared"], ["noah", "noah@test.invalid", "Noah Shared"],
    ["ava", "ava@test.invalid", "Ava Three"], ["ben", "ben@test.invalid", "Ben Three"], ["cal", "cal@test.invalid", "Cal Three"],
    ["fay", "fay@test.invalid", "Fay Original"], ["gus", "gus@test.invalid", "Gus Added"]]) S[who] = await onboard(T[who], email, name);
  S.zed = { ...(await onboard(ZED, "zed@test.invalid", "Zed Former")), tenantId: ZED };
  S.yan = { ...(await onboard(YAN, "yan@test.invalid", "Yan Current")), tenantId: YAN };
  psql(`update tenants set archived = true where id = '${ZED}'`);
});
after(() => smtp?.close());

describe("applicable lease", () => {
  test("each tenant resolves to their own current lease (1, 2, 3 tenants; former vs new household)", async () => {
    for (const [who, lease] of [["sam", L.u2], ["maya", L.u1], ["noah", L.u1], ["ava", L.u4], ["ben", L.u4], ["cal", L.u4], ["yan", L.u8], ["zed", L.u8old]]) {
      const r = await rpc("my_current_lease", S[who].token, { p_tenant: T[who] ?? S[who].tenantId });
      assert.equal(r.json, lease, who);
    }
    assert.equal((await rpc("my_current_lease", S.gus.token, { p_tenant: T.gus })).json, null, "Gus is in the unit but not on a lease");
    assert.equal((await rpc("my_current_lease", S.sam.token, { p_tenant: T.maya })).json, null, "a tenant cannot look up someone else's lease");
  });
  test("household members: names only, own household only", async () => {
    const m = (await rpc("my_lease_members", S.ben.token)).json;
    assert.deepEqual(m.map((x) => x.first_name).sort(), ["Ava", "Ben", "Cal"]);
    assert.ok(m.every((x) => Object.keys(x).sort().join() === "first_name,is_me,lease_id,tenant_id,user_id"), "no email/phone exposed");
    assert.deepEqual((await rpc("my_lease_members", S.sam.token)).json.map((x) => x.first_name), ["Sam"]);
    assert.deepEqual((await rpc("my_lease_members", S.yan.token)).json.map((x) => x.first_name), ["Yan"], "the former household is not a member");
  });
});

describe("one conversation per lease", () => {
  test("management -> Unit 4: one message, every member sees it, attributed to management", async () => {
    const r = await rest("/messages", { method: "POST", token: S.landlord.token, headers: { Prefer: "return=representation" },
      body: { sender_id: LANDLORD.id, recipient_id: S.ava.userId, tenant_id: T.ava, body: "Your maintenance appointment is Thursday." } });
    assert.equal(r.status, 201); assert.equal(r.json[0].lease_id, L.u4, "stamped with the lease");
    for (const who of ["ava", "ben", "cal"]) assert.ok((await bodies(who)).includes("Your maintenance appointment is Thursday."), who);
    for (const who of ["maya", "sam", "fay", "yan"]) assert.ok(!(await bodies(who)).includes("Your maintenance appointment is Thursday."), `${who} must not see Unit 4`);
  });
  test("replies from two tenants: everyone in the household sees both, in order, with the real sender", async () => {
    await say("ben", "Thursday works for me.");
    await say("cal", "I'll be home after 3 PM.");
    for (const who of ["ava", "ben", "cal"]) {
      const t = await thread(who);
      const tail = t.slice(-3).map((m) => m.body);
      assert.deepEqual(tail, ["Your maintenance appointment is Thursday.", "Thursday works for me.", "I'll be home after 3 PM."], who);
      assert.equal(t.find((m) => m.body === "Thursday works for me.").sender_id, S.ben.userId);
    }
    const ll = (await rest(`/messages?lease_id=eq.${L.u4}&select=id`, { token: S.landlord.token })).json;
    assert.equal(ll.length, 3, "management has ONE conversation of 3 messages for the household, not one per tenant");
  });
  test("unread is per person: Ben reading does not mark it read for Ava or Cal", async () => {
    const before = { ava: await unread("ava"), ben: await unread("ben"), cal: await unread("cal") };
    assert.equal(before.ava, 3); assert.equal(before.ben, 2); assert.equal(before.cal, 2, "own messages are never unread");
    assert.equal((await rpc("mark_lease_messages_read", S.ben.token)).status, 204);
    assert.equal(await unread("ben"), 0); assert.equal(await unread("ava"), 3); assert.equal(await unread("cal"), 2);
    await say("ava", "Thanks!");
    assert.equal(await unread("ben"), 1, "a new message after Ben read is unread for Ben");
  });
  test("a tenant cannot post into another lease (lease is derived, not chosen), nor as someone else", async () => {
    const r = await rest("/messages", { method: "POST", token: S.sam.token, headers: { Prefer: "return=representation" },
      body: { sender_id: S.sam.userId, recipient_id: LANDLORD.id, tenant_id: T.sam, lease_id: L.u4, body: "sneaky" } });
    assert.equal(r.status, 201); assert.equal(r.json[0].lease_id, L.u2, "lease_id from the caller is ignored");
    assert.ok(!(await bodies("ava")).includes("sneaky"));
    const spoof = await rest("/messages", { method: "POST", token: S.sam.token, body: { sender_id: S.sam.userId, recipient_id: LANDLORD.id, tenant_id: T.ava, body: "as Ava" } });
    assert.ok(spoof.status >= 400, "filing under another tenant is refused");
    const spoof2 = await rest("/messages", { method: "POST", token: S.ben.token, body: { sender_id: S.ava.userId, recipient_id: LANDLORD.id, tenant_id: T.ben, body: "as Ava" } });
    assert.ok(spoof2.status >= 400, "sending as a lease-mate is refused");
  });
  test("single-tenant household: Sam's conversation works exactly as before", async () => {
    await say("sam", "Hello from Unit 2");
    assert.ok((await bodies("sam")).includes("Hello from Unit 2"));
    assert.deepEqual((await thread("sam")).map((m) => m.lease_id), [L.u2, L.u2]);
  });
  test("existing (pre-migration) private messages are NOT exposed to co-tenants", async () => {
    psql(`alter table messages disable trigger messages_stamp_lease;
          insert into messages (tenant_id, sender_id, recipient_id, body) values ('${T.maya}', '${S.maya.userId}', '${LANDLORD.id}', 'old private note from Maya');
          alter table messages enable trigger messages_stamp_lease`);
    assert.ok((await bodies("maya")).includes("old private note from Maya"), "Maya still has her history");
    assert.ok(!(await bodies("noah")).includes("old private note from Maya"), "Noah does not");
  });
  test("former household and new household never see each other's conversation", async () => {
    await say("zed", "Zed's last message");   // Zed (archived) can still reach management under their old lease
    await say("yan", "Yan's first message");
    assert.ok(!(await bodies("yan")).includes("Zed's last message"));
    assert.ok(!(await bodies("zed")).includes("Yan's first message"));
  });
  test("the AI's answer to a message sent to management joins the household conversation (classify-and-route copies its audience)", async () => {
    const q = await say("noah", "Is our rent processing?");
    assert.equal(q.lease_id, L.u1);
    const r = await rest("/messages", { method: "POST", token: SERVICE, headers: { Prefer: "return=representation" },
      body: { sender_id: null, recipient_id: S.noah.userId, tenant_id: T.noah, lease_id: q.lease_id, body: "AI: your household's rent is processing.", agent_name: "Modus AI" } });
    assert.equal(r.status, 201); assert.equal(r.json[0].lease_id, L.u1);
    assert.ok((await bodies("maya")).includes("AI: your household's rent is processing."));
  });
  test("a private question to the assistant, and its answer, stay with the asker (and management); co-tenants never see them", async () => {
    const before = { ava: await unread("ava"), ben: await unread("ben"), cal: await unread("cal") };
    const q = await say("ava", "Can I sublet my room for the summer?", { private: true });
    assert.equal(q.lease_id, null, "not stamped with the lease");
    const a = await rest("/messages", { method: "POST", token: SERVICE, headers: { Prefer: "return=representation" },
      body: { sender_id: null, recipient_id: S.ava.userId, tenant_id: T.ava, body: "AI: subletting needs written approval from management.", agent_name: "Modus AI" } });
    assert.equal(a.json[0].lease_id, null, "the AI's answer to a private question is private");
    for (const b of ["Can I sublet my room for the summer?", "AI: subletting needs written approval from management."]) {
      assert.ok((await bodies("ava")).includes(b), "Ava has her own chat");
      for (const who of ["ben", "cal"]) assert.ok(!(await bodies(who)).includes(b), `${who} must not see Ava's assistant chat`);
      const ll = (await rest(`/messages?body=eq.${encodeURIComponent(b)}&select=id`, { token: S.landlord.token })).json;
      assert.equal(ll.length, 1, "management can review it");
    }
    assert.equal(await unread("ava"), before.ava + 1, "the answer is unread for Ava");
    assert.equal(await unread("ben"), before.ben, "and changes nothing for Ben");
    assert.equal(await unread("cal"), before.cal);
    const service = (await rest(`/messages?tenant_id=eq.${T.ben}&select=body`, { token: SERVICE })).json.map((m) => m.body);
    assert.ok(!service.includes("Can I sublet my room for the summer?"), "the AI's history for Ben (by Ben's tenant record) never includes Ava's chat");
  });
  test("the AI cannot be used to post into the household: a service-role row is shared only if asked, and only into the tenant's own lease", async () => {
    const r = await rest("/messages", { method: "POST", token: SERVICE, headers: { Prefer: "return=representation" },
      body: { sender_id: null, recipient_id: S.sam.userId, tenant_id: T.sam, lease_id: L.u4, body: "AI: misfiled", agent_name: "Modus AI" } });
    assert.equal(r.json[0].lease_id, L.u2, "re-derived from Sam's own lease");
    assert.ok(!(await bodies("ava")).includes("AI: misfiled"));
  });
});

describe("shared documents (stored once)", () => {
  test("lease document uploaded once: every member of the lease can open it; other households cannot", async () => {
    const path = `shared/${L.u4}/lease-agreement.pdf`;
    psql(`insert into storage.objects (bucket_id, name, owner) values ('lease-documents', '${path}', '${LANDLORD.id}')`);   // the upload (landlord policy)
    const d = await rest("/shared_documents", { method: "POST", token: S.landlord.token, headers: { Prefer: "return=representation" },
      body: { audience: "lease", lease_id: L.u4, title: "Executed lease agreement", category: "lease", storage_path: path } });
    assert.equal(d.status, 201, JSON.stringify(d.json));
    assert.equal(Number(psql(`select count(*) from storage.objects where name like 'shared/%'`)), 1, "one file, not one per tenant");
    for (const who of ["ava", "ben", "cal"]) {
      assert.deepEqual((await rest("/shared_documents?select=title", { token: S[who].token })).json.map((x) => x.title), ["Executed lease agreement"], who);
      assert.equal(psqlAs(S[who].userId, `select count(*) from storage.objects where bucket_id='lease-documents' and name='${path}'`), "1", `${who} can read the file`);
    }
    for (const who of ["maya", "sam", "yan"]) {
      assert.deepEqual((await rest("/shared_documents?select=title", { token: S[who].token })).json, [], who);
      assert.equal(psqlAs(S[who].userId, `select count(*) from storage.objects where name='${path}'`), "0", `${who} cannot read the file`);
    }
  });
  test("tenants cannot create, change or delete shared documents", async () => {
    const r = await rest("/shared_documents", { method: "POST", token: S.ava.token, body: { audience: "lease", lease_id: L.u4, title: "x", storage_path: "shared/x.pdf" } });
    assert.ok(r.status >= 400);
    await rest(`/shared_documents?lease_id=eq.${L.u4}`, { method: "DELETE", token: S.ben.token });
    assert.equal(Number(psql(`select count(*) from shared_documents where lease_id='${L.u4}'`)), 1);
  });
  test("property-wide document reaches every current household in the property; a personal document only its tenant", async () => {
    psql(`insert into storage.objects (bucket_id, name) values ('lease-documents', 'shared/${PROPERTY}/rules.pdf'), ('lease-documents', 'shared/tenant/${T.sam}/notice.pdf')`);
    for (const b of [{ audience: "property", property_id: PROPERTY, title: "Property rules", category: "rules", storage_path: `shared/${PROPERTY}/rules.pdf` },
                     { audience: "tenant", tenant_id: T.sam, title: "Personal notice", category: "notice", storage_path: `shared/tenant/${T.sam}/notice.pdf` }]) {
      assert.equal((await rest("/shared_documents", { method: "POST", token: S.landlord.token, body: b })).status, 201);
    }
    assert.deepEqual((await rest("/shared_documents?select=title&order=title", { token: S.sam.token })).json.map((x) => x.title), ["Personal notice", "Property rules"]);
    assert.deepEqual((await rest("/shared_documents?select=title&order=title", { token: S.maya.token })).json.map((x) => x.title), ["Property rules"]);
    assert.deepEqual((await rest("/shared_documents?select=title&order=title", { token: S.zed.token })).json.map((x) => x.title), [], "archived former tenant: nothing current");
  });
  test("existing per-tenant lease PDFs keep working unchanged", async () => {
    psql(`insert into storage.objects (bucket_id, name) values ('lease-documents', '${T.maya}/lease-1.pdf'); update tenants set lease_document_url = '${T.maya}/lease-1.pdf' where id = '${T.maya}'`);
    assert.equal(psqlAs(S.maya.userId, `select count(*) from storage.objects where name='${T.maya}/lease-1.pdf'`), "1");
    assert.equal(psqlAs(S.noah.userId, `select count(*) from storage.objects where name='${T.maya}/lease-1.pdf'`), "0", "personal stays personal");
  });
});

describe("lease management (landlord) and its financial integrity", () => {
  const rentSchedules = (lease) => Number(psql(`select count(*) from recurring_charges where lease_id='${lease}' and category='Rent'`));
  const payable = async (who) => (await rpc("a2_pay_rent_due", S[who].token, { p_tenant: T[who] })).json;

  test("tenants cannot call lease actions", async () => {
    const r = await rpc("lease_add_tenant", S.fay.token, { p_lease: L.u6, p_tenant: T.gus });
    assert.ok(r.status >= 400); assert.match(JSON.stringify(r.json), /Only management/);
  });
  test("adding Gus to Fay's lease: Gus joins the household, rent stays ONE $1,000 obligation", async () => {
    const before = await payable("fay");
    assert.equal(before.payable_cents, 100000);
    assert.equal((await rpc("lease_add_tenant", S.landlord.token, { p_lease: L.u6, p_tenant: T.gus })).status, 204);
    assert.equal(rentSchedules(L.u6), 1);
    assert.equal((await payable("gus")).payable_cents, 100000, "Gus sees the same shared $1,000");
    assert.equal((await payable("fay")).payable_cents, 100000, "Fay still owes $1,000, not $2,000");
    await say("fay", "Welcome Gus");
    assert.ok((await bodies("gus")).includes("Welcome Gus"), "Gus is in the household conversation");
  });
  test("a second Rent schedule on a lease is refused (no double billing), from any screen", async () => {
    const r = await rest("/recurring_charges", { method: "POST", token: S.landlord.token,
      body: { tenant_id: T.gus, category: "Rent", amount: 1000, start_date: "2026-12-01" } });
    assert.ok(r.status >= 400, "per-tenant rent on a shared lease is refused"); assert.match(JSON.stringify(r.json), /already has a rent schedule/);
    assert.equal(rentSchedules(L.u6), 1);
  });
  test("removing Gus: future conversation hidden from Gus, his history kept; the last member cannot be removed", async () => {
    assert.equal((await rpc("lease_remove_tenant", S.landlord.token, { p_lease: L.u6, p_tenant: T.gus })).status, 204);
    await say("fay", "After Gus left");
    const g = await bodies("gus");
    assert.ok(!g.includes("After Gus left")); assert.ok(!g.includes("Welcome Gus"), "Fay's household messages are no longer visible to Gus");
    const last = await rpc("lease_remove_tenant", S.landlord.token, { p_lease: L.u6, p_tenant: T.fay });
    assert.ok(last.status >= 400); assert.match(JSON.stringify(last.json), /End the lease instead/);
    assert.equal(rentSchedules(L.u6), 1);
  });
  test("removing the tenant the rent schedule is attached to moves it to a remaining member (rent keeps billing)", async () => {
    await rpc("lease_add_tenant", S.landlord.token, { p_lease: L.u6, p_tenant: T.gus });
    psql(`update recurring_charges set tenant_id='${T.gus}' where lease_id='${L.u6}'`);
    await rpc("lease_remove_tenant", S.landlord.token, { p_lease: L.u6, p_tenant: T.gus });
    assert.equal(psql(`select tenant_id from recurring_charges where lease_id='${L.u6}'`), T.fay);
  });
  test("renewal (Unit 2, from Dec 1): Pay Rent prices the NEW lease only; old lease history kept; payment lands on the new lease", async () => {
    const r = await rpc("lease_renew", S.landlord.token, { p_lease: L.u2, p_start: "2026-12-01", p_end: "2027-11-30", p_monthly_rent: 1250 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const newLease = r.json;
    assert.equal(psql(`select end_date from leases where id='${L.u2}'`), "2026-11-30");
    assert.equal(psql(`select count(*) from lease_tenants where tenant_id='${T.sam}'`), "2", "Sam is on both leases (history)");
    assert.equal(psql(`select count(*) from tenant_charges where lease_id='${L.u2}' and voided_at is not null`), "1", "the old lease's December schedule rent is voided");
    psql(`set role service_role; select count(*) from a2_generate_charges('2026-12-01')`);
    assert.equal((await rpc("my_current_lease", S.sam.token, { p_tenant: T.sam })).json, newLease);
    const due = await payable("sam");
    assert.equal(due.payable_cents, 125000, "December at the renewed rent, once (not $0, not $2,450)");
    assert.equal(psql(`select lease_start||'/'||lease_end from tenants where id='${T.sam}'`), "2026-12-01/2027-11-30", "legacy dates follow the lease");
    psql(`insert into tenant_payment_methods (tenant_id, stripe_customer_id, stripe_payment_method_id, bank_name, last4) values ('${T.sam}', 'cus_sam', 'pm_sam', 'TEST BANK', '3333')`);
    const pay = runEdge("create-payment-intent", { methods: { pm_sam: { customer: "cus_sam", last4: "3333" } }, requests: [{ token: S.sam.token,
      body: { tenant_id: T.sam, amount_cents: 125000, purpose: "rent", payment_method_id: "pm_sam", customer_id: "cus_sam" } }] });
    assert.equal(pay.results[0].status, 200, JSON.stringify(pay.results[0].body));
    assert.equal(psql(`select lease_id from payments where tenant_id='${T.sam}'`), newLease, "the payment and its lock are on the current lease");
  });
  test("renewal keeps the household's conversation history; new messages go to the renewed lease", async () => {
    // the household's shared conversation (Ava's private assistant chat is hers alone and is not part of it)
    const before = (await thread("ava")).filter((m) => m.lease_id).map((m) => m.body);
    assert.ok(before.includes("Thursday works for me."), "precondition: Ava sees Ben's earlier message");
    const r = await rpc("lease_renew", S.landlord.token, { p_lease: L.u4, p_start: "2026-12-01", p_end: "2027-11-30", p_monthly_rent: null });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const renewed = r.json;
    for (const who of ["ava", "ben", "cal"]) {
      assert.equal((await rpc("my_current_lease", S[who].token, { p_tenant: T[who] })).json, renewed, `${who} is on the renewed lease`);
      assert.deepEqual((await bodies(who)).filter((b) => before.includes(b)).length, before.length, `${who} keeps the earlier household conversation`);
    }
    for (const who of ["ava", "ben", "cal"]) assert.ok((await rest("/shared_documents?select=title", { token: S[who].token })).json.some((d) => d.title === "Executed lease agreement"),
      `${who} still sees the original lease agreement after renewal`);
    assert.deepEqual((await rest("/shared_documents?select=title&audience=eq.lease", { token: S.sam.token })).json.filter((d) => d.title === "Executed lease agreement"), [], "other households still don't");
    const m = await say("cal", "Cal after renewal");
    assert.equal(m.lease_id, renewed);
    assert.ok((await bodies("ava")).includes("Cal after renewal"));
    assert.ok(!(await bodies("sam")).includes("Cal after renewal"));
    const threads = await rest(`/messages?select=lease_id&tenant_id=in.(${T.ava},${T.ben},${T.cal})`, { token: S.landlord.token });
    assert.deepEqual([...new Set(threads.json.map((x) => x.lease_id).filter(Boolean))].sort(), [L.u4, renewed].sort(), "landlord sees one household across both leases");
  });
  test("ending a lease voids only not-yet-due schedule rent; renewing into an occupied period is refused", async () => {
    const r = await rpc("lease_end", S.landlord.token, { p_lease: L.u6, p_end: "2026-12-31" });
    assert.equal(r.status, 200);
    assert.equal(psql(`select end_date from recurring_charges where lease_id='${L.u6}'`), "2026-12-31");
    assert.equal(psql(`select count(*) from tenant_charges where lease_id='${L.u6}' and voided_at is null`), "1", "December stays owed");
    const overlap = await rpc("lease_create", S.landlord.token, { p_unit: UNIT.u6, p_start: "2026-12-15", p_end: null, p_tenants: [T.gus] });
    assert.ok(overlap.status >= 400); assert.match(JSON.stringify(overlap.json), /already has a lease/);
  });
  test("new household after the old lease ends: separate lease, conversation and documents", async () => {
    const r = await rpc("lease_create", S.landlord.token, { p_unit: UNIT.u6, p_start: "2027-01-01", p_end: "2027-12-31", p_tenants: [T.gus], p_monthly_rent: 1050 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(rentSchedules(r.json), 1);
    const bad = await rpc("lease_create", S.landlord.token, { p_unit: UNIT.u6, p_start: "2028-01-01", p_end: null, p_tenants: [T.sam] });
    assert.ok(bad.status >= 400, "a tenant of another unit cannot be put on this lease");
  });
});

describe("password reset (real Auth + email)", () => {
  test("Noah resets his password from the emailed link; the old password stops working", async () => {
    // supabase.auth.resetPasswordForEmail(email, { redirectTo }) sends exactly this request (ForgotPassword.jsx)
    const r = await http(AUTH, `/recover?redirect_to=${encodeURIComponent("http://localhost:5173/reset-password")}`, { method: "POST", body: { email: "noah@test.invalid" } });
    assert.ok(r.status < 300, JSON.stringify(r.json));
    const link = await smtp.linkFor("noah@test.invalid");
    const u = new URL(link);
    const v = await http(AUTH, u.pathname.replace(/^\/auth\/v1/, "") + u.search, { redirect: "manual" });
    const loc = v.headers.get("location") || "";
    const frag = new URLSearchParams(loc.split("#")[1] || "");
    assert.equal(frag.get("type"), "recovery"); assert.ok(loc.startsWith("http://localhost:5173/reset-password"));
    const put = await http(AUTH, "/user", { method: "PUT", token: frag.get("access_token"), body: { password: "Another-Horse-Battery-7" } });
    assert.equal(put.status, 200);
    assert.equal(await login("noah@test.invalid"), null, "old password refused");
    const fresh = await login("noah@test.invalid", "Another-Horse-Battery-7");
    assert.ok(fresh);
    assert.equal((await rpc("my_current_lease", fresh, { p_tenant: T.noah })).json, L.u1, "same tenant, same household after reset");
    const unknown = await http(AUTH, "/recover", { method: "POST", body: { email: "nobody@test.invalid" } });
    assert.ok(unknown.status < 300, "an unknown address gets the same answer (no account enumeration)");
  });
});

// psql as the signed-in user (RLS applies): used for storage.objects, which has no REST endpoint locally.
function psqlAs(userId, sql) {
  return psql(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '${userId}', true); ${sql}; commit;`)
    .split("\n").filter((l) => /^\d+$/.test(l)).pop();
}

// The notification code's own queries, run against the real schema through PostgREST with the service role (as the
// /api/notify function does). Email sending is replaced by a recorder: nothing leaves the machine.
describe("household notifications (real schema, recorded sends)", () => {
  const sendLog = [];
  const send = async (args) => { sendLog.push(args); return { ok: true, data: { id: `em_${sendLog.length}` } }; };
  let admin;
  before(async () => {
    const { createClient } = await import("@supabase/supabase-js");
    admin = createClient("http://127.0.0.1:54321", SERVICE, { auth: { persistSession: false } });
    // Production's maintenance_requests (created before this repo) relates to units: the existing ticket emails embed
    // units(...). The reconstructed local table lacks that foreign key; add it here, locally, so the same query runs.
    psql(`do $$ begin if not exists (select 1 from pg_constraint where conname = 'e2e_mr_unit_fk') then
            alter table maintenance_requests add constraint e2e_mr_unit_fk foreign key (unit_id) references units(id); end if; end $$;
          notify pgrst, 'reload schema'`);
    await new Promise((r) => setTimeout(r, 1500));
  });
  test("a management message to Unit 4 emails Ava, Ben and Cal once each, with a link to the conversation", async () => {
    const { managementMessage } = await import("../../api/_lib/messageNotify.js");
    const id = psql(`select id from messages where body = 'Your maintenance appointment is Thursday.'`);
    sendLog.length = 0;
    const r = await managementMessage({ db: admin, send, caller: { role: "landlord", user: { id: LANDLORD.id } }, body: { message_id: id }, retryDelayMs: 0 });
    assert.equal(r.status, "sent", JSON.stringify(r));
    assert.deepEqual(sendLog.map((s) => s.to[0]).sort(), ["ava@test.invalid", "ben@test.invalid", "cal@test.invalid"]);
    for (const s of sendLog) assert.match(s.html, /\/messages"/);
    assert.ok(!sendLog.some((s) => /sam@|maya@|noah@/.test(s.to[0])), "nobody outside the household");
  });
  test("a maintenance status update on Ben's ticket emails every member, not only Ben", async () => {
    const M = await import("../../api/_lib/maintenanceNotify.js");
    const unit = psql(`select unit_id from tenants where id='${T.ben}'`);
    const tk = psql(`insert into maintenance_requests (tenant_id, unit_id, title, status) values ('${T.ben}', '${unit}', 'Hallway light', 'in_progress') returning id`).split("\n")[0];
    sendLog.length = 0;
    const r = await M.ticketStatus({ db: admin, send, env: {}, caller: { role: "landlord", user: { id: LANDLORD.id } }, body: { ticket_id: tk }, retryDelayMs: 0 });
    assert.equal(r.status, "sent", JSON.stringify(r));
    assert.deepEqual(sendLog.map((s) => s.to[0]).sort(), ["ava@test.invalid", "ben@test.invalid", "cal@test.invalid"]);
    for (const s of sendLog) assert.match(s.html, new RegExp(`/maintenance/${tk}"`));
  });
});
