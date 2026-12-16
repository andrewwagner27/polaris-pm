// api/_lib/sms.js
// General-purpose Twilio SMS helper.
// sendSms() — landlord-only (LANDLORD_PHONE); destination never caller-supplied.
// sendTenantSms() — service-side consent check and a single pilot destination.
//
// ENV (all required):
//   TWILIO_ACCOUNT_SID
//   TWILIO_AUTH_TOKEN
//   TWILIO_FROM_NUMBER  (E.164: +15551234567) — also falls back to TWILIO_FROM for compat
//   LANDLORD_PHONE      (E.164: +15551234567)
//   SMS_ENABLED         must be "true" or nothing is sent
//
// Never throws. Returns { ok: boolean, sid?, status?, error? }.
// "ok: true" means Twilio accepted the message; it is NOT a delivery confirmation.

/* global Buffer, process */
import { isNonProductionDeployment } from "./deployEnv.js";

const E164 = /^\+[1-9]\d{7,14}$/;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 1_600;

export function smsConfig(env = process?.env ?? {}) {
  if (isNonProductionDeployment(env)) return { enabled: false, reason: "disabled_preview" };
  if (String(env.SMS_ENABLED || "").trim().toLowerCase() !== "true") return { enabled: false, reason: "disabled" };

  const from = String(env.TWILIO_FROM_NUMBER || env.TWILIO_FROM || "").trim();
  const to   = String(env.LANDLORD_PHONE || "").trim();
  const sid  = String(env.TWILIO_ACCOUNT_SID || "").trim();
  const auth = String(env.TWILIO_AUTH_TOKEN || "").trim();

  const missing = [
    !sid  && "TWILIO_ACCOUNT_SID",
    !auth && "TWILIO_AUTH_TOKEN",
    (!from || !E164.test(from)) && "TWILIO_FROM_NUMBER (must be E.164)",
    (!to   || !E164.test(to))   && "LANDLORD_PHONE (must be E.164)",
  ].filter(Boolean);

  if (missing.length) return { enabled: false, reason: "not_configured", missing };
  return { enabled: true, from, to, sid, auth };
}

// Returns true when all Twilio env vars are set (regardless of SMS_ENABLED).
// Used by the integrations-status endpoint.
export function twilioConfigured(env = process?.env ?? {}) {
  const from = String(env.TWILIO_FROM_NUMBER || env.TWILIO_FROM || "").trim();
  const to   = String(env.LANDLORD_PHONE || "").trim();
  return !!(
    env.TWILIO_ACCOUNT_SID &&
    env.TWILIO_AUTH_TOKEN &&
    from && E164.test(from) &&
    to   && E164.test(to)
  );
}

// Sanitize text: strip control chars, collapse whitespace, truncate.
export function smsBody(parts, max = 480) {
  const s = parts
    .filter(Boolean)
    // eslint-disable-next-line no-control-regex
    .map((p) => String(p).replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim())
    .join(" — ");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// Low-level: send one SMS to `to` (E.164). Requires creds already validated. Never throws.
async function twilioSend({ sid, auth, from, to, body, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const text = String(body || "").slice(0, MAX_BODY_CHARS);
  if (!text) return { ok: false, reason: "empty_body" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": "Basic " + Buffer.from(`${sid}:${auth}`).toString("base64"),
        },
        body: new URLSearchParams({ To: to, From: from, Body: text }),
        signal: controller.signal,
      },
    );
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) return { ok: false, reason: "twilio_error", http_status: res.status, error: String(data?.message || `HTTP ${res.status}`).slice(0, 200) };
    return { ok: true, sid: data?.sid ?? null, status: data?.status ?? null };
  } catch (err) {
    return { ok: false, reason: "network_error", error: err?.name === "AbortError" ? `timed out after ${timeoutMs} ms` : String(err?.message || err).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

// Send one SMS to LANDLORD_PHONE. Never throws.
export async function sendSms({ body, env = process?.env ?? {}, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const cfg = smsConfig(env);
  if (!cfg.enabled) return { ok: false, reason: cfg.reason, ...(cfg.missing ? { missing: cfg.missing } : {}) };
  return twilioSend({ ...cfg, body, fetchImpl, timeoutMs });
}

// Send one SMS to a specific tenant phone number (from tenants.phone).
// `to` must be E.164; if it isn't this returns { ok: false, reason: "invalid_phone" } immediately.
// SMS_ENABLED must still be "true" — same kill-switch as sendSms.
export async function sendTenantSms({ db, tenantId, body, env = process?.env ?? {}, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (env.TENANT_SMS_ENABLED !== "true") return { ok: false, reason: "disabled" };
  const cfg = smsConfig(env);
  if (!cfg.enabled) return { ok: false, reason: cfg.reason, ...(cfg.missing ? { missing: cfg.missing } : {}) };
  if (!tenantId || !db) return { ok: false, reason: "missing_tenant" };
  try {
    const { data: phone, error } = await db.rpc("sms_destination", {p_tenant:tenantId});
    if (error || !phone || !E164.test(phone)) return {ok:false, reason:"no_sms_permission"};
    if (phone !== env.TENANT_SMS_PILOT_PHONE) return {ok:false, reason:"outside_pilot"};
    return twilioSend({ sid: cfg.sid, auth: cfg.auth, from: cfg.from, to: phone, body, fetchImpl, timeoutMs });
  } catch {
    return {ok:false, reason:"consent_unavailable"};
  }
}

// Normalise a user-entered phone (strip spaces/dashes/parens) to E.164 US if possible.
// Returns null when the number can't be normalised.
export function normalizePhone(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits[0] === "1") return `+${digits}`;
  return null;
}
