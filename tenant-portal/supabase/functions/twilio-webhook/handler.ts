/**
 * twilio-webhook/handler.ts
 *
 * Handles two types of Twilio webhook callbacks:
 *   1. Inbound SMS  — a tenant texts the Modus number
 *   2. Status callback — Twilio reports delivery status for an outbound message
 *
 * All I/O is injected so the handler can be unit-tested without Twilio or Supabase.
 *
 * SECURITY
 *   Every request is validated against the Twilio HMAC-SHA1 signature BEFORE any
 *   database or business logic runs.  An invalid signature returns 403 immediately.
 *   Signature validation follows https://www.twilio.com/docs/usage/webhooks/webhooks-security
 *
 * COMPLIANCE
 *   STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT → opt-out recorded; no reply sent
 *     (Twilio's carrier-level STOP handling fires first; this is belt-and-suspenders)
 *   START, YES, UNSTOP                              → opt-in recorded; no reply sent
 *   HELP, INFO                                      → reply with help text; message persisted
 *
 * IDEMPOTENCY
 *   MessageSid is stored in messages.sms_message_sid with a UNIQUE index.
 *   A repeated webhook (Twilio retries on 5xx) is silently deduplicated.
 */

export type Deps = {
  /** TWILIO_AUTH_TOKEN from env — used for HMAC-SHA1 signature verification */
  authToken: string;
  publicUrl?: string;
  accountSid?: string;
  senderNumber?: string;
  allowReplies?: boolean;
  notificationsOnly?: boolean;
  /** Route inbound SMS to the right message thread */
  routeInbound: (params: {
    from: string;    // E.164
    body: string;
    messageSid: string;
  }) => Promise<{ persisted: boolean; reply?: string }>;
  /** Record a delivery status update */
  recordStatus: (params: {
    messageSid: string;
    status: string;
    errorCode?: string;
    errorMessage?: string;
  }) => Promise<void>;
  /** Check opt-out status */
  isOptedOut: (phone: string) => Promise<boolean>;
  /** Record STOP command opt-out */
  recordOptOut: (phone: string) => Promise<void>;
  /** Record START command opt-in */
  recordOptIn: (phone: string) => Promise<void>;
};

/** Keyword sets (all matched case-insensitively after trimming) */
const STOP_WORDS  = new Set(["STOP","STOPALL","UNSUBSCRIBE","CANCEL","END","QUIT","REVOKE","OPTOUT","OPT OUT"]);
const START_WORDS = new Set(["START","YES","UNSTOP"]);
const HELP_WORDS  = new Set(["HELP","INFO"]);

// Clear requests to stop texts that aren't a bare keyword ("please stop", "stop texting me"). A tenant writing about a
// leak that won't stop, or asking someone to stop by, must keep their alerts. Checked one sentence at a time.
const TEXTS = "(?:texts?|texting|text messages?|messages?|messaging|sms|alerts?|notifications?)";
const OPT_OUT_REQUESTS = [
  /^(?:(?:please|pls|just|ok|okay|hi|hello) )*(?:stop|stop ?all|end|quit|cancel|unsubscribe|revoke|opt ?out)(?: (?:please|pls|now|all|it|this|thanks|thank you))*$/,
  /\bunsubscribe\b/, /\bopt(?:ing)? ?(?:me )?out\b/, /^(?:please )?remove me$/, /\b(?:remove|take) (?:me|my (?:phone )?number|this number) (?:from|off)\b/,
  new RegExp(`\\b(?:stop|quit|end|cancel) (?:(?:sending|getting|receiving|all|any|the|these|those|this|my|your|me|us|with|automated|modus) )*${TEXTS}\\b`),
  /\bstop contacting (?:me|us|this number)\b/, new RegExp(`\\bno more ${TEXTS}\\b`),
  /\b(?:do not|dont|never) (?:text|message|sms|contact)(?: (?:me|us|this (?:number|phone)|again|any ?more).*)?$/,
  new RegExp(`\\b(?:do not|dont|no longer) (?:want|wish)(?: to)? (?:(?:get|receive|be sent|have|any|more|these|those|your|the) )*${TEXTS}\\b`),
  /\b(?:revoke|withdraw) (?:my )?(?:text |sms |texting )?(?:consent|permission)\b/,
];
export const asksToStopTexts = (body: string): boolean => body.toLowerCase().replace(/['’`]/g, "").split(/[.!?;,\n]+/)
  .map((part) => part.replace(/[^\p{L}\p{N}]+/gu, " ").trim()).some((part) => part !== "" && OPT_OUT_REQUESTS.some((r) => r.test(part)));

const HELP_TEXT = "Modus PM: For support, sign in at https://www.getmodusam.com and open Messages. Reply STOP to unsubscribe. Standard msg rates apply.";

function twimlOk(body?: string): Response {
  const xml = body
    ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escXml(body)}</Message></Response>`
    : `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`;
  return new Response(xml, { status: 200, headers: { "Content-Type": "text/xml" } });
}

function escXml(s: string): string {
  return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}

/**
 * Validate the Twilio HMAC-SHA1 signature.
 *
 * Algorithm (https://www.twilio.com/docs/usage/webhooks/webhooks-security):
 *   1. Concatenate URL + sorted key=value pairs (all POST body fields, alphabetical)
 *   2. HMAC-SHA1 using the AuthToken as the key
 *   3. Base64-encode result
 *   4. Compare to X-Twilio-Signature header (constant-time)
 */
export async function validateTwilioSignature({
  authToken,
  url,
  params,
  signature,
}: {
  authToken: string;
  url: string;
  params: Record<string, string>;
  signature: string;
}): Promise<boolean> {
  if (!authToken || !signature) return false;

  const sortedKeys = Object.keys(params).sort();
  const dataToSign = url + sortedKeys.map(k => k + params[k]).join("");

  const keyBytes  = new TextEncoder().encode(authToken);
  const dataBytes = new TextEncoder().encode(dataToSign);

  const cryptoKey = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, dataBytes);
  const computed = btoa(String.fromCharCode(...new Uint8Array(sig)));

  // Constant-time comparison
  if (computed.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Main handler — called by index.ts with real deps or by tests with mocked deps.
 */
export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  // --- Parse form body ---
  let form: Record<string, string>;
  try {
    const text = await req.text();
    const sp = new URLSearchParams(text);
    form = Object.fromEntries(sp.entries());
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  // --- Validate Twilio signature ---
  const signature = req.headers.get("x-twilio-signature") ?? "";
  const url = deps.publicUrl ?? req.url;

  const valid = await validateTwilioSignature({
    authToken: deps.authToken,
    url,
    params: form,
    signature,
  });
  if (!valid) {
    console.error("twilio-webhook: invalid signature");
    return new Response("Forbidden", { status: 403 });
  }

  const eventType = form["EventType"] ?? "";
  const messageSid = form["MessageSid"] ?? form["SmsSid"] ?? "";
  if (deps.accountSid && form.AccountSid !== deps.accountSid) return new Response("Forbidden", {status:403});
  if (!messageSid) return new Response("Missing MessageSid", {status:400});

  // ── Status callback ──────────────────────────────────────────────────────
  // Twilio sends these when delivery status changes (queued→sent→delivered etc)
  if ((form["MessageStatus"] && form["MessageStatus"] !== "received") || eventType.includes("Status")) {
    if (deps.senderNumber && form.From !== deps.senderNumber) return new Response("Forbidden", {status:403});
    await deps.recordStatus({
      messageSid,
      status:       form["MessageStatus"] ?? form["SmsStatus"] ?? "unknown",
      errorCode:    form["ErrorCode"],
      errorMessage: form["ErrorMessage"],
    });
    return twimlOk();
  }

  // ── Inbound SMS ──────────────────────────────────────────────────────────
  const from = form["From"] ?? "";
  if (deps.senderNumber && form.To !== deps.senderNumber) return new Response("Forbidden", {status:403});
  const body = (form["Body"] ?? "").trim();
  const keyword = (form.OptOutType || body).trim().toUpperCase();

  if (!from || !messageSid) {
    return new Response("Missing From or MessageSid", { status: 400 });
  }

  // Compliance: STOP / START / HELP keywords
  // Twilio's own decision (OptOutType) always wins over reading the words.
  if (STOP_WORDS.has(keyword) || (deps.notificationsOnly && !form.OptOutType && asksToStopTexts(body))) {
    await deps.recordOptOut(from);
    // No TwiML reply — Twilio's carrier-level STOP handling already replied
    return twimlOk();
  }

  if (START_WORDS.has(keyword)) {
    await deps.recordOptIn(from);
    return twimlOk();
  }

  // Provider-managed HELP and one-way alerts. Never create a support thread from a text.
  if (deps.notificationsOnly) return twimlOk();

  if (HELP_WORDS.has(keyword)) {
    // Still persist the HELP message in the conversation
    await deps.routeInbound({ from, body, messageSid });
    return twimlOk(deps.allowReplies === false || form.OptOutType ? undefined : HELP_TEXT);
  }

  // Check opt-out before persisting
  if (await deps.isOptedOut(from)) {
    // Opted-out tenant sent a message; Twilio should have blocked it at carrier level.
    // Silently drop (no reply, no DB write).
    return twimlOk();
  }

  // Route the inbound message into the conversation thread
  if (!body) return twimlOk();
  const result = await deps.routeInbound({ from, body, messageSid });
  if (deps.allowReplies === false) return twimlOk();
  if (!result.persisted) {
    // Unknown phone — tenant not found in Modus
    return twimlOk("Your message could not be delivered. Contact your property manager directly.");
  }

  return twimlOk(result.reply);
}
