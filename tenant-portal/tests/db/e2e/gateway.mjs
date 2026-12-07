// Local stand-in for the Supabase gateway: /auth/v1 -> GoTrue, /rest/v1 -> PostgREST,
// /functions/v1/update-tenant-onboarding -> same checks as the Edge Function. Test infra only.
import http from "node:http";
import { SERVICE } from "./keys.mjs";
import { execFileSync } from "node:child_process";
const PG = ["-h", "localhost", "-p", process.env.PGPORT || "55432", "-U", "postgres", "-d", process.env.E2E_DB || "modus_e2e", "-At", "-v", "ON_ERROR_STOP=1"];
// Storage stand-in: every object operation runs as the signed-in user against storage.objects, so the same RLS
// policies decide (no service-role shortcut). File bytes are kept in memory. Test infra only.
const files = new Map();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
function asUser(sub, sql) {
  if (!/^[0-9a-f-]{36}$/.test(sub)) throw new Error("bad sub");
  return execFileSync("psql", [...PG, "-c", `begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '${sub}', true); ${sql}; commit;`],
    { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD || "postgres" } }).toString().split("\n").filter((l) => /^\d+$/.test(l)).pop();
}
const safe = (s) => /^[\w./ -]+$/.test(s) && !s.includes("..");
async function callerId(req) {
  const u = await fetch(AUTH + "/user", { headers: { Authorization: req.headers.authorization || "" } });
  return u.status === 200 ? (await u.json()).id : null;
}
async function storage(req, res, body) {
  const url = new URL(req.url, "http://x"); const p = decodeURIComponent(url.pathname.slice("/storage/v1".length));
  let m;
  if ((m = p.match(/^\/object\/sign\/([\w-]+)\/(.+)$/)) && req.method === "GET") {   // the signed link itself
    if (url.searchParams.get("token") !== "e2e-" + Buffer.from(`${m[1]}/${m[2]}`).toString("base64url")) return json(res, 400, { error: "bad token" });
    const h = { "Content-Type": "application/pdf", ...cors };
    if (url.searchParams.has("download")) h["Content-Disposition"] = `attachment; filename="${url.searchParams.get("download") || m[2].split("/").pop()}"`;
    res.writeHead(200, h); return res.end(files.get(`${m[1]}/${m[2]}`) || PDF);
  }
  const sub = await callerId(req); if (!sub) return json(res, 401, { error: "Authentication required" });
  if ((m = p.match(/^\/object\/sign\/([\w-]+)\/(.+)$/))) {                           // createSignedUrl: must be able to SELECT the object
    if (!safe(m[2])) return json(res, 400, { error: "bad path" });
    const n = asUser(sub, `select count(*) from storage.objects where bucket_id='${m[1]}' and name='${m[2]}'`);
    if (n !== "1") return json(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
    return json(res, 200, { signedURL: `/object/sign/${m[1]}/${m[2]}?token=e2e-${Buffer.from(`${m[1]}/${m[2]}`).toString("base64url")}` });
  }
  if ((m = p.match(/^\/object\/([\w-]+)\/(.+)$/)) && req.method === "POST") {      // upload
    if (!safe(m[2])) return json(res, 400, { error: "bad path" });
    try { asUser(sub, `insert into storage.objects (bucket_id, name, owner) values ('${m[1]}', '${m[2]}', '${sub}')`); }
    catch { return json(res, 403, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }); }
    files.set(`${m[1]}/${m[2]}`, body); return json(res, 200, { Key: `${m[1]}/${m[2]}` });
  }
  if ((m = p.match(/^\/object\/([\w-]+)$/)) && req.method === "DELETE") {             // remove([paths])
    const names = (JSON.parse(body.toString() || "{}").prefixes || []).filter(safe);
    const out = [];
    for (const n of names) if (asUser(sub, `with d as (delete from storage.objects where bucket_id='${m[1]}' and name='${n}' returning 1) select count(*) from d`) === "1") { files.delete(`${m[1]}/${n}`); out.push({ name: n }); }
    return json(res, 200, out);
  }
  return json(res, 404, { error: "storage route not in the stand-in" });
}
const AUTH = "http://127.0.0.1:9999", REST = "http://127.0.0.1:3301";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "Access-Control-Expose-Headers": "*" };
const readBody = (req) => new Promise(r => { const c = []; req.on("data", d => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
async function forward(req, res, base, path, body) {
  const headers = { ...req.headers }; delete headers.host; delete headers["content-length"];
  const r = await fetch(base + path, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body, redirect: "manual" });
  const out = {}; r.headers.forEach((v, k) => { if (!k.startsWith("access-control-") && !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v; });
  res.writeHead(r.status, { ...out, ...cors }); res.end(Buffer.from(await r.arrayBuffer()));
}
const json = (res, s, o) => { if (s >= 400) console.log("json", s, JSON.stringify(o).slice(0, 300)); res.writeHead(s, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(o)); };
http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const body = await readBody(req);
    if (req.url.startsWith("/auth/v1")) return forward(req, res, AUTH, req.url.slice(8), body);
    if (req.url.startsWith("/verify")) return forward(req, res, AUTH, req.url, body);   // local GoTrue builds links without /auth/v1
    if (req.url.startsWith("/rest/v1")) return forward(req, res, REST, req.url.slice(8), body);
    if (req.url.startsWith("/functions/v1/update-tenant-onboarding")) {
      const u = await fetch(AUTH + "/user", { headers: { Authorization: req.headers.authorization || "" } });
      if (u.status !== 200) return json(res, 401, { error: "Authentication required" });
      const caller = await u.json(); const b = JSON.parse(body.toString() || "{}");
      if (!b.tenant_id) return json(res, 400, { error: "tenant_id required" });
      const sh = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
      const t = await (await fetch(`${REST}/tenants?id=eq.${b.tenant_id}&select=id,user_id`, { headers: sh })).json();
      if (!t.length) return json(res, 404, { error: "Tenant not found" });
      if (t[0].user_id !== caller.id) return json(res, 403, { error: "Not authorized for this tenant" });
      const up = {};
      for (const k of ["name", "phone"]) if (typeof b[k] === "string" && b[k].trim()) up[k] = b[k].trim();
      for (const k of ["emergency_contact_name", "emergency_contact_phone", "emergency_contact_relationship"]) if (typeof b[k] === "string") up[k] = b[k].trim();
      if (!Object.keys(up).length) return json(res, 200, { ok: true, updated: 0 });
      const r = await fetch(`${REST}/tenants?id=eq.${b.tenant_id}`, { method: "PATCH", headers: sh, body: JSON.stringify(up) });
      return r.ok ? json(res, 200, { ok: true }) : json(res, 500, { error: await r.text() });
    }
    if (req.url.startsWith("/functions/v1/create-setup-intent")) {   // stand-in: same ownership check, no Stripe call
      const u = await fetch(AUTH + "/user", { headers: { Authorization: req.headers.authorization || "" } });
      if (u.status !== 200) return json(res, 401, { error: "Authentication required" });
      const caller = await u.json(); const b = JSON.parse(body.toString() || "{}");
      const sh = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };
      const t = await (await fetch(`${REST}/tenants?id=eq.${b.tenant_id}&select=id,user_id`, { headers: sh })).json();
      if (!t.length || t[0].user_id !== caller.id) return json(res, 403, { error: "Not authorized for this tenant" });
      return json(res, 200, { client_secret: "seti_e2e_secret_" + b.tenant_id.slice(-3), customer_id: "cus_e2e_" + b.tenant_id.slice(-3) });
    }
    if (req.url.startsWith("/functions/v1/")) return json(res, 503, { error: "not available in local e2e" });
    if (req.url.startsWith("/storage/v1")) return storage(req, res, body);
    if (req.url.startsWith("/realtime")) return json(res, 404, {});
    json(res, 404, { error: "no route" });
  } catch (e) { json(res, 502, { error: String(e) }); }
}).listen(54321, "127.0.0.1", () => console.log("gateway :54321"));
