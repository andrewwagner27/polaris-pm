// Stand-in for api.stripe.com only (every other request goes to the real local stack). Mirrors the response
// fields create-payment-intent reads. Idempotency-Key is honoured like Stripe: same key → same PaymentIntent.
// Per-payment-method delays let a test hold one request at an exact point to reproduce a race.
// deno-lint-ignore-file no-explicit-any
export const calls: { method: string; path: string; key?: string | null; body?: Record<string, string> }[] = [];
export const delays: Record<string, number> = {};                // pm id -> ms delay on GET /v1/payment_methods/:id
export const methods: Record<string, { customer: string; last4: string }> = {};
export const chargeAmounts: Record<string, number> = {};      // charge id -> amount, for GET /v1/charges/:id
const byKey = new Map<string, any>(); let n = 0;
const realFetch = globalThis.fetch;
const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input: any, init: any = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.hostname !== "api.stripe.com") return realFetch(input, init);
  const method = (init.method || "GET").toUpperCase();
  const key = init.headers?.["Idempotency-Key"] ?? null;
  const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : undefined;
  calls.push({ method, path: url.pathname, key, body });
  let m = url.pathname.match(/^\/v1\/payment_methods\/(.+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (delays[id]) await new Promise((r) => setTimeout(r, delays[id]));
    const pm = methods[id];
    return pm ? ok({ id, type: "us_bank_account", customer: pm.customer, us_bank_account: { last4: pm.last4, bank_name: "TEST BANK" } })
              : new Response(JSON.stringify({ error: { message: "No such PaymentMethod" } }), { status: 404 });
  }
  m = url.pathname.match(/^\/v1\/charges\/([^/?]+)$/);
  if (m) {   // expanded the way stripe-events.js asks for it (balance_transaction, application_fee, transfer)
    const id = decodeURIComponent(m[1]); const amount = chargeAmounts[id] ?? 0; const fee = Math.round(amount * 0.05);
    return ok({ id, amount, balance_transaction: { id: `txn_${id}`, fee: 80, net: amount - 80 },
      application_fee: { id: `fee_${id}`, amount: fee }, transfer: { id: `tr_${id}`, amount: amount - fee, destination: "acct_test_fixture" },
      transfer_data: { destination: "acct_test_fixture" } });
  }
  m = url.pathname.match(/^\/v1\/accounts\/(.+)$/);
  if (m) return ok({ id: decodeURIComponent(m[1]), details_submitted: true, charges_enabled: true, payouts_enabled: true, capabilities: { transfers: "active" } });
  if (url.pathname === "/v1/payment_intents" && method === "POST") {
    if (key && byKey.has(key)) return ok(byKey.get(key));
    const pi = { id: `pi_e2e_${crypto.randomUUID().slice(0, 13)}_${++n}`, object: "payment_intent", status: "processing", amount: Number(body?.amount),
      application_fee_amount: Number(body?.application_fee_amount), customer: body?.customer, payment_method: body?.payment_method };
    if (key) byKey.set(key, pi);
    return ok(pi);
  }
  return new Response(JSON.stringify({ error: { message: `fake stripe: unhandled ${method} ${url.pathname}` } }), { status: 400 });
};
