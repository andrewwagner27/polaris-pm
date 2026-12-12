// Reused formatters must print exactly what the originals print, and background loading must never cross accounts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFastIntl } from "../src/lib/fastIntl.js";
import { registerPreload, runPreloads } from "../src/lib/preload.js";
import { clearPageState, pageEpoch, peekPageState, seedPage } from "../src/lib/pageState.js";

test("cached formatting is identical to the original for every shape of call", () => {
  const dates = [new Date("2026-12-12T19:43:30Z"), new Date("2026-01-01T00:00:00Z"), new Date(NaN)];
  const nums = [0, -1234.5, 1330, 0.005, NaN, 1e9];
  const dOpts = [undefined, {}, { month: "short", day: "numeric" }, { month: "long", day: "numeric", year: "numeric" }, { weekday: "short" }, { hour: "numeric", minute: "2-digit" }, { timeZone: "America/New_York" }, { dateStyle: "medium" }, { month: "short", hour: "numeric" }];
  const nOpts = [undefined, { minimumFractionDigits: 2 }, { style: "currency", currency: "USD" }, { maximumFractionDigits: 0 }];
  const run = () => {
    const out = [];
    for (const l of ["en-US", undefined, ["en-US"]]) {
      for (const d of dates) for (const o of dOpts) for (const m of ["toLocaleDateString", "toLocaleTimeString", "toLocaleString"]) {
        try { out.push(d[m](l, o)); } catch (e) { out.push(e.name); }
      }
      for (const n of nums) for (const o of nOpts) out.push(n.toLocaleString(l, o));
    }
    return out;
  };
  const before = run();
  installFastIntl();
  assert.deepEqual(run(), before);
  assert.deepEqual(run(), before, "and again from the cache");
});

test("a preloaded page is never stored for the next person, and never replaces newer data", () => {
  clearPageState();
  const born = pageEpoch();
  clearPageState();
  seedPage("p", { "p.a": 1 }, born);
  assert.equal(peekPageState("p.a"), undefined);
  seedPage("p", { "p.a": 2 }, pageEpoch());
  seedPage("p", { "p.a": 3 }, pageEpoch());
  assert.equal(peekPageState("p.a"), 2);
});

test("preloads run one at a time, survive a failure, and stop when the portal closes", async () => {
  const ran = [];
  registerPreload("tenant", async () => { ran.push("a"); throw new Error("offline"); });
  registerPreload("tenant", async () => { ran.push("b"); });
  await runPreloads("tenant", {}, { delay: 0 }).done;
  assert.deepEqual(ran, ["a", "b"]);
  const p = runPreloads("tenant", {}, { delay: 0 });
  p.stop();
  await p.done;
  assert.equal(ran.length, 2);
});
