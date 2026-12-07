// Runs a REAL Edge Function (supabase/functions/<name>/index.ts) against the local stack with fake Stripe.
// stdin: { fn, env, methods, delays, requests: [{ token, body, startAfterMs }] } → stdout: { results, stripe }
// deno-lint-ignore-file no-explicit-any
import { calls, chargeAmounts, delays, methods } from "./fake_stripe.ts";
const input = JSON.parse(new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer()));
for (const [k, v] of Object.entries(input.env || {})) Deno.env.set(k, String(v));
Object.assign(methods, input.methods || {}); Object.assign(delays, input.delays || {}); Object.assign(chargeAmounts, input.charges || {});
await import(new URL(`../../../../supabase/functions/${input.fn}/index.ts`, import.meta.url).href);
const handler = (globalThis as any).__edgeHandler;
const results = await Promise.all(input.requests.map(async (r: any) => {
  if (r.startAfterMs) await new Promise((res) => setTimeout(res, r.startAfterMs));
  const headers = r.raw !== undefined ? { "Content-Type": "application/json", ...(r.headers || {}) }
    : { "Content-Type": "application/json", Authorization: `Bearer ${r.token}`, Origin: "http://localhost:5173" };
  const res = await handler(new Request(`http://local/functions/v1/${input.fn}`, { method: "POST", headers,
    body: r.raw !== undefined ? r.raw : JSON.stringify(r.body) }));
  const text = await res.text(); let parsed: any = text; try { parsed = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, body: parsed };
}));
console.log(JSON.stringify({ results, stripe: calls }));
Deno.exit(0);
