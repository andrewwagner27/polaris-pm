// December 2026 small fixes: the app downloads in parts, and the payment repair tool compares its key safely.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { reloadForNewVersion, createArea } from "../src/lib/area.js";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = read("src/App.jsx");
const screens = [...app.matchAll(/^const (\w+) = (\w+)\.screen\("(\w+)"\);$/gm)];

test("every screen named in App is exported by its area file, under the same name", () => {
  assert.ok(screens.length >= 40);
  for (const [, name, area, exported] of screens) {
    assert.equal(name, exported);
    const line = read(`src/areas/${area}.js`).match(new RegExp(`export \\{ (?:default as )?${name} \\} from "\\.\\./(\\w+)";`));
    assert.ok(line, `${name} is in areas/${area}.js`);
    assert.ok(fs.existsSync(new URL(`../src/${line[1]}.jsx`, import.meta.url)), line[1]);
  }
  for (const [, used] of app.matchAll(/element=\{<(\w+)/g)) {
    assert.match(app, new RegExp(`(?:const|function|import) ${used}\\b|import \\{[^}]*\\b${used}\\b`), `${used} is defined`);
  }
});

test("no portal's screens are part of the first download", () => {
  const eager = [...app.matchAll(/^import .* from "\.\/(\w+)";/gm)].map((m) => m[1]);
  for (const file of eager) assert.ok(!screens.some(([, name]) => name === file) && !/Layout$/.test(file), `${file} is loaded by everyone`);
  assert.match(app, /<AreaBoundary>\s*<Routes>/);
});

test("the PDF tools download only when a PDF is made", () => {
  for (const f of ["src/LandlordReports.jsx", "src/lib/conversationExport.js"]) {
    assert.doesNotMatch(read(f), /^import .*jspdf/m, f);
    assert.match(read(f), /await Promise\.all\(\[import\("jspdf"\), import\("jspdf-autotable"\)\]\)/, f);
  }
});

test("an area is fetched once, and a failed early fetch is tried again", async () => {
  let calls = 0;
  const area = createArea(async () => { if (++calls === 1) throw new Error("offline"); return { A: () => null }; });
  await area.prefetch();
  await Promise.all([area.prefetch(), area.prefetch()]);
  await area.prefetch();
  assert.equal(calls, 2);
});

test("a screen that can't download fails once and shows Try again, instead of asking forever", async () => {
  // 2026-12-21: dropping the failed request made every render ask again, so the page stayed blank.
  assert.match(read("src/lib/area.js"), /const get = \(\) => \(request \?\?= load\(\)\.then\(\(m\) => \(loaded = m\)\)\);/);
  assert.match(read("src/AreaBoundary.jsx"), /Try again/);
});

test("a missing file reloads the page once, never in a loop", () => {
  const kept = new Map(); let reloads = 0;
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const go = (now) => reloadForNewVersion({ storage, reload: () => reloads++, now });
  assert.equal(go(1_000_000), true);
  assert.equal(go(1_030_000), false);
  assert.equal(go(1_070_000), true);
  assert.equal(reloads, 2);
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem() {} };
  assert.equal(reloadForNewVersion({ storage: blocked, reload: () => reloads++ }), false);
  assert.equal(reloads, 2);
});

test("reconcile-payment checks the service key with the shared constant-time check, before anything else", () => {
  const src = read("supabase/functions/reconcile-payment/index.ts");
  assert.match(src, /if \(!isServiceRoleRequest\(req\)\) \{\n\s+return new Response\("Unauthorized", \{ status: 401 \}\);/);
  assert.doesNotMatch(src, /!== serviceRoleKey/);
  assert.ok(src.indexOf("isServiceRoleRequest(req)") < src.indexOf("req.json()"));
});
