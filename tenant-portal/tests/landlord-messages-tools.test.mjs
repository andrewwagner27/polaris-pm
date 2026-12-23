// The landlord's Messages page: ticket drafts, quick replies, one AI label, and the staged migration behind Pause AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { ticketDraft } from "../src/lib/ticketDraft.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const page = read("src/LandlordMessages.jsx");

test("a ticket draft takes its title, category and priority from the message", () => {
  assert.deepEqual(ticketDraft("the kitchen sink is dripping. It started Monday."),
    { title: "The kitchen sink is dripping", description: "the kitchen sink is dripping. It started Monday.", category: "plumbing", priority: "normal" });
  assert.equal(ticketDraft("Water is pouring through the ceiling!").priority, "urgent");
  assert.equal(ticketDraft("We have no heat").category, "hvac");
  assert.equal(ticketDraft("The dishwasher is leaking").category, "appliance");
  assert.equal(ticketDraft("The water heater is making noise").category, "plumbing");
  assert.equal(ticketDraft("Can you call me?").category, "");
  assert.deepEqual(ticketDraft(undefined), { title: "", description: "", category: "", priority: "normal" });
  const long = ticketDraft("word ".repeat(60)).title;
  assert.ok(long.length <= 80 && long.endsWith("word…"));
});

test("no made-up phone number: the urgent line comes from settings, and there are four quick replies", () => {
  assert.doesNotMatch(page, /555-0100/);
  assert.match(page, /managementContact\(import\.meta\.env\.VITE_MANAGEMENT_URGENT_PHONE/);
  const list = page.slice(page.indexOf("const QUICK_REPLIES"), page.indexOf("];", page.indexOf("const QUICK_REPLIES")));
  assert.equal(list.trim().split("\n").length - 1, 4);
});

test("an AI message has one label, and the AI switch changes only after the database has it", () => {
  assert.equal(page.split("Modus AI · Auto-reply").length, 2);
  assert.doesNotMatch(page, /AI reply</);
  const toggle = page.slice(page.indexOf("async function togglePause"), page.indexOf("const startTicket"));
  assert.ok(toggle.indexOf("if (error)") < toggle.indexOf("setPausedIds"));
  assert.match(page, /pausedIds: paused\.error \? null/, "hidden until the migration is applied");
});

test("the migration: landlord only, and a ticket must match the tenant's own unit", () => {
  const sql = read("supabase/migrations/STAGED_20261224000000_messages_pause_and_tickets.sql");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.ai_pauses from public, anon, authenticated/);
  assert.match(sql, /using \(public\.is_landlord\(\)\) with check \(public\.is_landlord\(\)\)/);
  assert.match(sql, /for insert to authenticated\n  with check \(public\.is_landlord\(\)/);
  assert.match(sql, /t\.unit_id is not distinct from maintenance_requests\.unit_id/);
});

test("in a real database: only the landlord can pause the AI or open a ticket, and only for the tenant's own unit", async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function public.is_landlord() returns boolean language sql as $$ select current_setting('app.landlord', true) = 'yes' $$;
    create table tenants (id uuid primary key, unit_id uuid);
    create table maintenance_requests (id uuid primary key default gen_random_uuid(), tenant_id uuid, unit_id uuid, title text not null);
    alter table maintenance_requests enable row level security;
    grant usage on schema public, auth to authenticated; grant select on tenants to authenticated; grant insert on maintenance_requests to authenticated;
    insert into tenants values ('${id(1)}','${id(7)}'),('${id(2)}','${id(8)}');`);
  const sql = read("supabase/migrations/STAGED_20261224000000_messages_pause_and_tickets.sql");
  await db.exec(sql);
  const as = async (landlord, q) => {
    await db.exec(`set app.landlord='${landlord ? "yes" : "no"}'; set role authenticated;`);
    try { return (await db.query(q)).rows; } finally { await db.exec("reset role"); }
  };
  const pause = `insert into ai_pauses(tenant_id) values ('${id(1)}') on conflict (tenant_id) do nothing`;
  const ticket = (unit) => `insert into maintenance_requests(tenant_id,unit_id,title) values ('${id(1)}','${id(unit)}','x')`;
  await assert.rejects(as(false, pause), /row-level security/);
  await as(true, pause); await as(true, pause);
  assert.equal((await as(true, "select tenant_id from ai_pauses")).length, 1);
  assert.equal((await as(false, "select tenant_id from ai_pauses")).length, 0);
  await as(false, "delete from ai_pauses");
  assert.equal((await as(true, "select tenant_id from ai_pauses")).length, 1, "a tenant can't switch it back on");
  await as(true, "delete from ai_pauses");
  assert.equal((await as(true, "select tenant_id from ai_pauses")).length, 0);
  await assert.rejects(as(false, ticket(7)), /row-level security/);
  await assert.rejects(as(true, ticket(8)), /row-level security/);
  await as(true, ticket(7));
  await db.exec(read("supabase/migrations/ROLLBACK_STAGED_20261224000000_messages_pause_and_tickets.sql"));
  await assert.rejects(as(true, ticket(7)), /row-level security/);
  await db.exec(sql);   // can be applied again after a rollback
});
