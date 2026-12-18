/**
 * send-sms/handler.ts
 *
 * Sends an outbound SMS from the Modus landlord number to a tenant.
 * Called by the LandlordMessages UI (and optionally ManagerMessages) when
 * the landlord/manager sends a message to a tenant who has an SMS channel.
 *
 * REQUEST (POST JSON):
 *   {
 *     "tenant_id": "uuid",          -- tenant to send to
 *     "body": "text",               -- message body (<=1600 chars)
 *     "idempotency_key": "string"   -- client-supplied key to prevent duplicate sends
 *   }
 *
 * RESPONSE:
 *   200 { "message_sid": "...", "message_id": "uuid" }
 *   400 { "error": "..." }
 *   409 { "error": "duplicate", "existing_message_id": "uuid" }
 *
 * SAFETY RULES
 *   1. TWILIO_ENABLED must be "true" (env) -- defaults to false. This prevents
 *      accidental outbound SMS during development.
 *   2. Opt-out check before every send. A message to an opted-out number is
 *      persisted in Modus (audit trail) but NOT sent via Twilio.
 *   3. Body is capped at 1600 chars (Twilio max for a single message, before
 *      concatenation; we keep it simple and enforce this server-side).
 *   4. Only callers with a valid Supabase JWT who are landlord or manager (for
 *      their assigned properties) may send.
 *   5. Live sending is guarded by TWILIO_ENABLED so the whole feature can be
 *      built and tested before A2P 10DLC registration is complete.
 */

export type Deps = {
  enabled: boolean;                // TWILIO_ENABLED === "true"
  /** Look up a tenant's E.164 phone, SMS consent, and their landlord's user ID */
  resolveTenant: (tenantId: string) => Promise<{
    phone_e164: string | null;
    sms_consent: boolean;
    landlord_id: string | null;
    user_id: string;
    tenant_id: string;
  } | null>;
  /** Check if a phone has opted out */
  isOptedOut: (phone: string) => Promise<boolean>;
  /** Persist the message to the messages table (always, even if not sent).
   *  Called BEFORE sendViaTwilio to atomically claim the idempotency slot. */
  persistMessage: (params: {
    senderId: string;
    recipientId: string;
    tenantId: string;
    body: string;
    messageSid: string | null;
    deliveryStatus: string;
    source: string;
    idempotencyKey: string;
  }) => Promise<{ message_id: string } | { duplicate: true; existing_id: string }>;
  /** Update delivery status + SID after Twilio attempt (send case only) */
  updateMessageStatus: (params: {
    messageId: string;
    messageSid: string | null;
    deliveryStatus: string;
  }) => Promise<void>;
  /** Send via Twilio REST API -- only called when enabled && not opted out */
  sendViaTwilio: (params: {
    to: string;
    body: string;
  }) => Promise<{ sid: string }>;
  /** ID of the authenticated caller (landlord or manager user ID) */
  callerId: string;
};

const MAX_BODY = 1600;

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  let payload: { tenant_id?: string; body?: string; idempotency_key?: string };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const { tenant_id, body, idempotency_key } = payload ?? {};

  if (typeof tenant_id !== "string" || !tenant_id) return json({ error: "tenant_id required" }, 400);
  if (typeof body !== "string" || !body.trim()) return json({ error: "body required" }, 400);
  if (typeof idempotency_key !== "string" || !idempotency_key.trim() || idempotency_key.length > 200) return json({ error: "idempotency_key required" }, 400);

  const trimmedBody = body.trim().slice(0, MAX_BODY);

  // --- Resolve tenant ---
  const tenant = await deps.resolveTenant(tenant_id);
  if (!tenant) return json({ error: "Tenant not found" }, 404);

  if (!tenant.phone_e164) {
    return json({ error: "Tenant has no SMS phone number on file" }, 422);
  }
  if (!tenant.sms_consent) {
    return json({ error: "Tenant has not consented to SMS" }, 422);
  }
  if (!tenant.landlord_id || !tenant.user_id) {
    return json({ error: "Could not resolve landlord for tenant" }, 422);
  }

  // --- Opt-out check (fail-closed: any lookup failure blocks the send) ---
  let optedOut = true; // safe default: block until we can confirm opt-in
  try {
    optedOut = await deps.isOptedOut(tenant.phone_e164);
    if (typeof optedOut !== "boolean") {
      console.error("send-sms: isOptedOut returned non-boolean; blocking send", optedOut);
      optedOut = true;
    }
  } catch (err) {
    console.error("send-sms: opt-out lookup failed; blocking send", err);
    return json({ error: "Opt-out check unavailable; message not sent" }, 503);
  }

  // --- Determine pre-send status (non-send cases have final status now) ---
  const willSend = deps.enabled && !optedOut;
  const preStatus = willSend ? "pending"
    : optedOut               ? "opted_out"
                             : "disabled";

  // --- Persist FIRST to atomically claim idempotency slot before any network call ---
  const persisted = await deps.persistMessage({
    senderId:        deps.callerId,
    recipientId:     tenant.user_id,
    tenantId:        tenant_id,
    body:            trimmedBody,
    messageSid:      null,
    deliveryStatus:  preStatus,
    source:          "sms",
    idempotencyKey:  idempotency_key,
  });

  if ("duplicate" in persisted) {
    return json({ error: "duplicate", existing_message_id: persisted.existing_id }, 409);
  }

  // --- Attempt Twilio delivery (only if enabled and not opted out) ---
  let messageSid: string | null = null;
  let finalStatus = preStatus;

  if (willSend) {
    try {
      const result = await deps.sendViaTwilio({
        to: tenant.phone_e164,
        body: "Modus: New message. Sign in at https://www.getmodusam.com and open Messages to read or reply. Text replies aren't monitored. STOP to opt out.",
      });
      messageSid = result.sid;
      finalStatus = "queued";
    } catch (err) {
      console.error("send-sms: Twilio API error", err);
      finalStatus = "failed";
    }
    // Update the already-persisted record with real SID and final delivery status.
    await deps.updateMessageStatus({
      messageId:      persisted.message_id,
      messageSid,
      deliveryStatus: finalStatus,
    });
  }

  return json({ message_sid: messageSid, message_id: persisted.message_id });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
