// tests/maintenance-form.test.mjs
// Tenant maintenance form failure handling (src/MaintenanceRequestForm.jsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/MaintenanceRequestForm.jsx", import.meta.url), "utf8");

import { missingPhotosNote, photosExpected, uploadTicketPhotos } from "../src/lib/ticketPhotos.js";

test("photo names are unique per photo (no same-millisecond collision) and failures are counted, not dropped", async () => {
  const real = Date.now; Date.now = () => 1;   // every photo in the same millisecond
  try {
    const names = [];
    const client = { storage: { from: () => ({ upload: async (p) => { names.push(p); return { error: names.length === 2 ? { message: "x" } : null }; } }) } };
    const out = await uploadTicketPhotos(client, "t1", [{ name: "a.jpg" }, { name: "a.jpg" }, { name: "b.PNG" }]);
    assert.equal(new Set(names).size, 3);
    assert.equal(out.failed, 1); assert.equal(out.paths.length, 2);
    assert.match(names[2], /^t1\/.*\.png$/);
  } finally { Date.now = real; }
  assert.match(src, /couldn't be uploaded\. Your request was still saved/);
});

test("a save failure shows an inline error (no blocking alert) and keeps the form; the button never stays stuck", () => {
  assert.ok(!/alert\(/.test(src), "no window.alert");
  assert.match(src, /setSubmitError\("We couldn't save your request\./);
  assert.match(src, /\} finally \{\s*setLoading\(false\);\s*\}/);
  assert.match(src, /role="alert"[^>]*>\{submitError\}/);
});

test("the management alert is requested right after the ticket is saved, before slow photo uploads", () => {
  const insert = src.indexOf('from("maintenance_requests").insert(');
  const alertAt = src.indexOf("notifyNewMaintenanceTicket({ ticketId: data.id })");
  const photosAt = src.indexOf("await uploadTicketPhotos(supabase, data.id");
  assert.ok(insert > 0 && alertAt > insert && photosAt > alertAt);
});

test("a photo or a reason is expected, but never holds up an urgent or emergency report", () => {
  assert.equal(photosExpected({ priority: "normal", severity: { level: "routine" } }), true);
  assert.equal(photosExpected({ priority: "urgent", severity: null }), false);
  assert.equal(photosExpected({ priority: "low", severity: { level: "emergency" } }), false);
  assert.match(src, /photosExpected\([\s\S]{0,160}photos\.length === 0 && !\(noPhoto && noPhotoReason\.trim\(\)\)/);
});
test("management is told when there are no photos, with the tenant's reason", () => {
  assert.equal(missingPhotosNote({ photos: ["x"] }), "");
  assert.match(missingPhotosNote({ photos: [], availability: { no_photo_reason: "It's a noise" } }), /It's a noise/);
  assert.match(missingPhotosNote({ photos: null }), /Ask the tenant for some/);
});
test("photo evidence can't be removed, and the rollback restores the previous rules", () => {
  const sql = (n) => readFileSync(new URL(`../supabase/migrations/${n}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(sql("STAGED_20261214180000_repair_photos.sql"), /NOT coalesce\(NEW\.photos, '\{\}'\) @> coalesce\(OLD\.photos, '\{\}'\)/);
  const body = (t) => t.split("$function$")[1];
  assert.equal(body(sql("ROLLBACK_STAGED_20261214180000_repair_photos.sql")), body(sql("STAGED_20261214000000_manager_ticket_updates.sql")));
});
