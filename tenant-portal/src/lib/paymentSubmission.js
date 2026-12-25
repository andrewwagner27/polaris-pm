// src/lib/paymentSubmission.js
// One confirmed payment = one reference = at most one bank debit (F-01, F-02, F-04).
//
// A reference is made when the confirmation window opens and is kept on the device until the outcome is known, so a
// dropped connection, a reload or a closed tab can never turn one confirmation into two debits. When the answer is
// lost, the page asks what happened (check_only) and never sends the payment again by itself.

const KEY = "modus.pay.open.";
const memory = new Map();   // used when the browser blocks storage (private mode)

export function newReference() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));   // older phones
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Exactly what the tenant is approving. Nothing that loads later can change it.
export function openConfirmation({ method, amountCents, payableCents, repeatOf = null }) {
  return Object.freeze({ reference: newReference(), method: Object.freeze({ ...method }), amountCents, payableCents, repeatOf });
}

export function rememberSubmission(tenantId, { reference, amountCents }) {
  const v = JSON.stringify({ reference, amountCents, at: Date.now() });
  memory.set(tenantId, v);
  try { localStorage.setItem(KEY + tenantId, v); } catch { /* memory only */ }
}
export function forgetSubmission(tenantId) {
  memory.delete(tenantId);
  try { localStorage.removeItem(KEY + tenantId); } catch { /* memory only */ }
}
export function openSubmission(tenantId) {
  if (!tenantId) return null;
  let v = memory.get(tenantId);
  try { v = localStorage.getItem(KEY + tenantId) || v; } catch { /* memory only */ }
  try { const o = JSON.parse(v); return o?.reference && o.amountCents > 0 ? o : null; } catch { return null; }
}

// supabase.functions.invoke → { httpStatus, body }. httpStatus 0: no answer reached the page.
export async function ask(client, body, timeoutMs = 60000) {
  let timer;
  try {
    const { data, error } = await Promise.race([
      client.functions.invoke("create-payment-intent", { body }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out")), timeoutMs); }),
    ]);
    if (!error) return { httpStatus: 200, body: data };
    const res = error.context;
    if (typeof res?.status !== "number") return { httpStatus: 0, body: null };
    let parsed = null;
    try { parsed = await (res.clone ? res.clone() : res).json(); } catch { /* not our endpoint's answer */ }
    return { httpStatus: res.status, body: parsed };
  } catch {
    return { httpStatus: 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

// What an answer to a payment means:
//   submitted | unconfirmed | lost (ask what happened) | balance_changed | repeat | refused (nothing was charged)
export function readAnswer({ httpStatus, body }) {
  if (httpStatus === 200 && !body?.error) {
    if (["processing", "succeeded"].includes(body?.status)) return { kind: "submitted", amountCents: body.amount_cents ?? null };
    return { kind: "lost" };
  }
  const code = body?.code, message = body?.error;
  if (code === "unconfirmed" || body?.payment_intent_id) return { kind: "unconfirmed", message };
  if (code === "balance_changed") return { kind: "balance_changed", message };
  if (code === "repeat_amount") return { kind: "repeat", earlierAt: body.earlier_at };
  if (code === "not_submitted") return { kind: "refused", message };
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && message) return { kind: "refused", message };
  return { kind: "lost" };   // no answer, a timeout, or an error page from somewhere in between
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Asks what happened to a reference. Returns { state: "submitted" | "not_submitted" | "unconfirmed" | "unreachable", amountCents }.
export async function findOutcome(client, tenantId, reference, delays = [0, 2500, 5000]) {
  let last = { state: "unreachable" };
  for (const d of delays) {
    if (d) await wait(d);
    const { httpStatus, body } = await ask(client, { tenant_id: tenantId, submission_id: reference, check_only: true, purpose: "rent" }, 30000);
    if (httpStatus === 200 && ["submitted", "not_submitted"].includes(body?.state)) return { state: body.state, amountCents: body.amount_cents ?? null };
    if (httpStatus === 200 && body?.state === "unconfirmed") last = { state: "unconfirmed", amountCents: body.amount_cents ?? null };
  }
  return last;
}
