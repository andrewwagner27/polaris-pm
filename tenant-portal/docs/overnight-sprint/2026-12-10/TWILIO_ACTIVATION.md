# Twilio SMS Integration — Activation Guide

## Status: IMPLEMENTED, NOT ACTIVATED

The complete SMS integration is built and tested (1180/0 tests). Live outbound SMS
is guarded by `TWILIO_ENABLED=false` and will not fire until you explicitly activate it.

---

## What was built

| Component | File |
|-----------|------|
| DB migration (messages.source, sms_opt_outs, sms_delivery_log) | `supabase/migrations/20261211000000_twilio_sms.sql` |
| Inbound webhook (signature validation, STOP/START/HELP, tenant routing) | `supabase/functions/twilio-webhook/` |
| Outbound send endpoint (opt-out check, idempotency, delivery tracking) | `supabase/functions/send-sms/` |
| Webhook tests (23 tests) | `tests/twilio-webhook.test.mjs` |
| Send-SMS tests (12 tests) | `tests/send-sms.test.mjs` |
| LandlordMessages SMS routing + delivery indicators | `src/LandlordMessages.jsx` |

---

## Prerequisites before activation

### 1. Twilio account setup
- Active Twilio account at console.twilio.com
- Phone number provisioned (A2P 10DLC registered number for US production)
- **A2P 10DLC** (US carrier registration):
  - Register Brand (business information)
  - Register Campaign (use case: "Account Notifications" or "Customer Care")
  - Assign phone number to campaign
  - Wait for carrier approval (typically 2–10 business days)

### 2. Set Supabase secrets (via CLI or dashboard)
```bash
npx supabase secrets set --env-file - << 'EOF'
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token_here
TWILIO_FROM_NUMBER=+16145550000
TWILIO_ENABLED=false
EOF
```

Set `TWILIO_ENABLED=true` ONLY after A2P registration is approved and you have
tested with your own number.

### 3. Configure Twilio webhook URLs
In Twilio console, for your phone number:
- **A Message Comes In** → `https://<project>.supabase.co/functions/v1/twilio-webhook`
- **Status Callback** → same URL (the handler detects MessageStatus vs From fields)

### 4. Apply the DB migration
```bash
npx supabase db push --linked
```

### 5. Deploy Edge Functions
```bash
npx supabase functions deploy twilio-webhook
npx supabase functions deploy send-sms
```

### 6. Add tenant phone numbers
In Modus, edit each tenant's profile to add `phone_e164` (E.164 format: +1XXXXXXXXXX).
Once a tenant has a phone number, messages from the landlord will route via SMS.

---

## Testing before A2P approval

You can test the full integration using synthetic webhook events:

```bash
# Test inbound SMS (from your personal number)
curl -X POST https://<project>.supabase.co/functions/v1/twilio-webhook \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "From=%2B16145550001&Body=Hello&MessageSid=SMtest001&X-Twilio-Signature=..."

# Compute the correct signature using scripts/compute-twilio-sig.mjs (see below)
```

---

## Compliance notes

- **STOP** handling: The webhook records opt-outs programmatically. Twilio's carrier-level
  STOP handling also applies and is the primary gate.
- **START / UNSTOP**: The webhook records opt-ins; this restores messaging capability.
- **HELP**: The webhook replies with help text and persists the message.
- **Opted-out tenants**: Both inbound messages (silently dropped) and outbound sends
  (message persisted with status `opted_out` but NOT sent to Twilio) are handled.
- Never send unsolicited bulk marketing via this integration.
