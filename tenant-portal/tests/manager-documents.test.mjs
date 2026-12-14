// Documents tab of the manager workspace, and the staged access rules behind it. Behaviour against a real database and
// storage server was checked separately; these keep the safety-relevant parts from being edited away.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const page = read("src/ManagerDocuments.jsx");
const sql = read("supabase/migrations/STAGED_20261214120000_manager_documents.sql");

test("a new document is visible to management only unless someone chooses otherwise", () => {
  assert.match(page, /setForm\(\{ audience: "management"/);
});
test("files go to the uploader's own folder for the property, and a failed save leaves no orphaned file", () => {
  assert.match(page, /`shared\/manager\/\$\{property\}\/\$\{user\.id\}\/\$\{crypto\.randomUUID\(\)\}/);
  assert.match(page, /if \(row\.error\) \{\n\s+await supabase\.storage\.from\(BUCKET\)\.remove\(\[path\]\)/);
});
test("web pages and scripts can't be uploaded", () => {
  const types = page.match(/const TYPES = \{([^}]*)\}/)[1];
  assert.doesNotMatch(types, /html|svg|js/);
});
test("managers: assigned properties only, own uploads only, and a row can't point at another file", () => {
  for (const p of ["read", "insert", "delete"]) assert.match(sql, new RegExp(`POLICY shared_documents_manager_${p}[\\s\\S]*?is_manager_for\\(shared_document_property\\(`));
  assert.match(sql, /starts_with\(storage_path, 'shared\/manager\/'/);
  assert.match(sql, /manager_delete[\s\S]*?uploaded_by = auth\.uid\(\)/);
  assert.doesNotMatch(sql, /manager_update|FOR ALL/);
});
