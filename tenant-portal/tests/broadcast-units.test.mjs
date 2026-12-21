// Landlord broadcast by unit: who gets the message for a chosen set of units.
// Conversations are built the way the inbox builds them (buildHouseholdThreads), so a shared lease is one
// conversation. Nothing is sent: the test checks the rows the broadcast would insert.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildHouseholdThreads } from "../src/lib/leaseConversation.js";
import { unitGroups, occupiedUnitIds, broadcastAudience, broadcastInserts, selectionLabel, filterGroups, propertyCount } from "../src/lib/broadcastAudience.js";

const TODAY = "2026-12-21";
const P1 = "prop-clifton", P2 = "prop-other";
const properties = [{ id: P1, name: "12009 Clifton" }, { id: P2, name: "Annex" }];
const U = (n, p = P1) => ({ id: `u${n}${p === P2 ? "b" : ""}`, unit_number: String(n), property_id: p });
const units = [U(10), U(2), U(1), U(3), U(4), U(5), U(7), U(1, P2)];   // out of order on purpose

const T = (id, name, unit, extra = {}) => ({ id, name, unit_id: unit, user_id: `user-${id}`, archived: false, initials: name[0], ...extra });
const tenants = [
  T("ava", "Ava Lee", "u1"),
  T("ben", "Ben Park", "u2"), T("cal", "Cal Park", "u2"),                 // shared lease, Unit 2
  T("dee", "Dee Former", "u4", { archived: true }), T("eli", "Eli Now", "u4"), // Unit 4: old tenant archived
  T("fay", "Fay Gone", "u5", { archived: true }),                          // Unit 5: only an archived tenant → vacant
  T("gus", "Gus Ten", "u10"),
  T("hal", "Hal Seven", "u7"), T("ivy", "Ivy Seven", "u7", { user_id: null }), // shared lease, Ivy never signed up
  T("jo", "Jo Annex", "u1b"),
  // Unit 3: nobody
];
const lease = (tenant_id, lease_id) => ({ tenant_id, lease_id, leases: { start_date: "2026-06-01", created_at: "2026-05-01" } });
const leaseRows = [lease("ava", "L1"), lease("ben", "L2"), lease("cal", "L2"), lease("dee", "L4old"), lease("eli", "L4"),
  lease("fay", "L5"), lease("gus", "L10"), lease("hal", "L7"), lease("ivy", "L7"), lease("jo", "L1b")];

// What the inbox hands the modal: active tenants and active conversations only.
const active = tenants.filter((t) => !t.archived);
const threads = buildHouseholdThreads(tenants, leaseRows, { today: TODAY }).filter((t) => !t.archived);
const groups = unitGroups(units, properties, active);

const recipientsOf = (unitIds) => {
  const { conversations, people } = broadcastAudience(threads, unitIds);
  return {
    rows: broadcastInserts(conversations, { landlordId: "owner", body: "Water off Tuesday" }),
    people: people.filter((p) => p.reached).map((p) => p.id).sort(),
    skipped: people.filter((p) => !p.reached).map((p) => p.id).sort(),
  };
};

describe("unit picker list", () => {
  test("grouped by property, unit numbers in counting order, with tenant names", () => {
    assert.deepEqual(groups.map((g) => g.propertyName), ["12009 Clifton", "Annex"]);
    assert.deepEqual(groups[0].units.map((u) => u.unitNumber), ["1", "2", "3", "4", "5", "7", "10"]);
    assert.deepEqual(groups[0].units.find((u) => u.id === "u2").tenantNames, ["Ben Park", "Cal Park"]);
    assert.deepEqual(groups[0].units.find((u) => u.id === "u4").tenantNames, ["Eli Now"]);   // archived Dee not shown
  });

  test("a unit with no tenant, or only archived ones, is vacant and not pickable", () => {
    const u = (id) => groups[0].units.find((x) => x.id === id);
    assert.equal(u("u3").vacant, true);
    assert.equal(u("u5").vacant, true);
    assert.ok(!occupiedUnitIds(groups).includes("u3"));
    assert.ok(!occupiedUnitIds(groups).includes("u5"));
    assert.equal(occupiedUnitIds(groups).length, 6);
  });
});

describe("who receives a broadcast", () => {
  test("chosen units only; a shared lease gets ONE message that reaches both tenants", () => {
    const r = recipientsOf(["u1", "u2"]);
    assert.equal(r.rows.length, 2);                                  // Unit 1 + the Unit 2 household
    assert.deepEqual(r.people, ["ava", "ben", "cal"]);
    const unit2 = r.rows.find((x) => x.tenant_id === "ben" || x.tenant_id === "cal");
    assert.ok(unit2, "the Unit 2 household gets a message");
    assert.ok(r.rows.every((x) => x.sender_id === "owner" && x.body === "Water off Tuesday"));
    assert.ok(!r.rows.some((x) => ["gus", "eli", "hal", "jo"].includes(x.tenant_id)));
  });

  test("an archived tenant in a chosen unit gets nothing; the current tenant does", () => {
    const r = recipientsOf(["u4"]);
    assert.deepEqual(r.rows.map((x) => x.tenant_id), ["eli"]);
    assert.deepEqual(r.people, ["eli"]);
  });

  test("picking a vacant unit sends nothing", () => {
    for (const id of ["u3", "u5"]) {
      const r = recipientsOf([id]);
      assert.equal(r.rows.length, 0, id);
      assert.deepEqual(r.people, [], id);
    }
  });

  test("a co-tenant still on an invite is listed as skipped; the household still gets one message", () => {
    const r = recipientsOf(["u7"]);
    assert.deepEqual(r.rows.map((x) => [x.tenant_id, x.recipient_id]), [["hal", "user-hal"]]);
    assert.deepEqual(r.people, ["hal"]);
    assert.deepEqual(r.skipped, ["ivy"]);
  });

  test("All units: every occupied unit, each household once, no one twice", () => {
    const r = recipientsOf(occupiedUnitIds(groups));
    assert.equal(r.rows.length, 6);                                  // 1, 2 (shared), 4, 7 (shared), 10, Annex 1
    assert.equal(new Set(r.rows.map((x) => x.recipient_id)).size, r.rows.length);
    assert.deepEqual(r.people, ["ava", "ben", "cal", "eli", "gus", "hal", "jo"]);
    assert.ok(!r.people.includes("dee") && !r.people.includes("fay"));
  });

  test("the same unit picked twice still sends one message", () => {
    const r = recipientsOf(["u2", "u2"]);
    assert.equal(r.rows.length, 1);
    assert.deepEqual(r.people, ["ben", "cal"]);
  });

  test("nothing chosen sends nothing", () => {
    assert.equal(recipientsOf([]).rows.length, 0);
  });
});

describe("picker label", () => {
  test("names the choice", () => {
    assert.equal(selectionLabel(groups, [], { all: true }), "All units");
    assert.equal(selectionLabel(groups, []), "Choose units");
    assert.equal(selectionLabel(groups, ["u10", "u2"]), "Units 2 and 10");
    assert.equal(selectionLabel(groups, ["u4"]), "Unit 4");
    assert.equal(selectionLabel(groups, ["u1", "u1b"]), "Units 12009 Clifton 1 and Annex 1");
  });
});

describe("picker at scale", () => {
  test("long selections are summarised", () => {
    const five = ["u1", "u2", "u4", "u7", "u10"];
    assert.equal(selectionLabel(groups, five), "All of 12009 Clifton (5 units)");   // every occupied unit there
    assert.equal(selectionLabel(groups, [...five, "u1b"]), "6 units in 2 properties");
  });

  test("search: property name keeps all its units; otherwise unit number or tenant name", () => {
    assert.deepEqual(filterGroups(groups, "annex").map((g) => [g.propertyName, g.units.length]), [["Annex", 1]]);
    assert.deepEqual(filterGroups(groups, "park").flatMap((g) => g.units.map((u) => u.id)), ["u2"]);
    assert.deepEqual(filterGroups(groups, "10").flatMap((g) => g.units.map((u) => u.id)), ["u10"]);
    assert.equal(filterGroups(groups, "1")[0].units.length, 7);   // "12009 Clifton" itself matches: all its units
    assert.deepEqual(filterGroups(groups, "unit 7").flatMap((g) => g.units.map((u) => u.id)), ["u7"]);
    assert.equal(filterGroups(groups, "nobody-here").length, 0);
    assert.equal(filterGroups(groups, "  ").length, groups.length);
  });

  test("property count ignores vacant units", () => {
    assert.deepEqual(propertyCount(groups[0], new Set(["u1", "u3"])), { chosen: 1, total: 5 });
  });

  test("100 buildings, 5000 units, 6000 tenants: list and audience build quickly and correctly", () => {
    const props = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, name: `Building ${String(i).padStart(3, "0")}` }));
    const us = props.flatMap((p) => Array.from({ length: 50 }, (_, j) => ({ id: `${p.id}-u${j + 1}`, unit_number: String(j + 1), property_id: p.id })));
    const ts = us.flatMap((u, k) => (k % 10 === 0 ? [] : [T(`${u.id}-a`, "A " + u.id, u.id), ...(k % 5 === 0 ? [T(`${u.id}-b`, "B " + u.id, u.id)] : [])]));
    const t0 = Date.now();
    const g = unitGroups(us, props, ts);
    const th = buildHouseholdThreads(ts, [], { today: TODAY });
    const pick = g[3].units.filter((u) => !u.vacant).map((u) => u.id);
    const a = broadcastAudience(th, pick);
    assert.ok(Date.now() - t0 < 1000, "under a second");
    assert.equal(g.length, 100);
    assert.equal(occupiedUnitIds(g).length, 4500);
    assert.equal(selectionLabel(g, pick.slice(0, 10)), "10 units in Building 003");
    assert.equal(a.people.length, pick.length + pick.filter((id) => ts.some((t) => t.id === id + "-b")).length);
  });
});
