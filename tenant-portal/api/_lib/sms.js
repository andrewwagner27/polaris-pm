// api/_lib/sms.js
// General-purpose Twilio SMS helper for landlord notifications.
// Sends to LANDLORD_PHONE only — the destination is never caller-supplied.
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

// Send one SMS to LANDLORD_PHONE. Never throws.
export async function sendSms({ body, env = process?.env ?? {}, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const cfg = smsConfig(env);
  if (!cfg.enabled) return { ok: false, reason: cfg.reason, ...(cfg.missing ? { missing: cfg.missing } : {}) };

  const text = String(body || "").slice(0, MAX_BODY_CHARS);
  if (!text) return { ok: false, reason: "empty_body" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": "Basic " + Buffer.from(`${cfg.sid}:${cfg.auth}`).toString("base64"),
        },
        body: new URLSearchParams({ To: cfg.to, From: cfg.from, Body: text }),
        signal: controller.signal,
      },
    );
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      return { ok: false, reason: "twilio_error", http_status: res.status, error: String(data?.message || `HTTP ${res.status}`).slice(0, 200) };
    }
    return { ok: true, sid: data?.sid ?? null, status: data?.status ?? null };
  } catch (err) {
    const error = err?.name === "AbortError" ? `timed out after ${timeoutMs} ms` : String(err?.message || err).slice(0, 200);
    return { ok: false, reason: "network_error", error };
  } finally {
    clearTimeout(timer);
  }
}
