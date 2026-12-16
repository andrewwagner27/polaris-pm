# Modus SMS pilot

## Local verification

Use Node 24 from tenant-portal. Run `node --test tests/send-sms.test.mjs tests/twilio-webhook.test.mjs tests/sms-integration.test.mjs tests/comms-remediation.test.mjs`.
The adapter tests use simulated Twilio requests, including signed delivery receipts, and a simulated database.

For an isolated local database with the original Twilio tables already present, run this PowerShell command. The test creates temporary synthetic records and rolls back the entire transaction.

```powershell
@('BEGIN;', (Get-Content -Raw supabase/migrations/20261215000300_sms_foundation.sql), (Get-Content -Raw tests/db/sms_foundation.sql), 'ROLLBACK;') | docker exec -i supabase_db_Modus-dev psql -U postgres -v ON_ERROR_STOP=1
```

## Release order

1. Verify the Twilio account, sender, approved US messaging registration and opt-in language. Configure provider-managed HELP and STOP responses. The pilot returns empty TwiML to avoid extra replies.
2. Keep TENANT_SMS_ENABLED off on both Vercel and Supabase. Leave VITE_TENANT_SMS_ENABLED off. Existing staff SMS switches are separate.
3. Apply the foundation migration after the original SMS tables exist. Confirm the resident, owner and lease mappings in the target environment. No existing contact should be automatically enrolled.
4. Deploy send-sms with JWT verification and twilio-webhook with Twilio signature verification. The latter alone has verify_jwt disabled. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER on Supabase. Use the exact public HTTPS URL formed from SUPABASE_URL plus /functions/v1/twilio-webhook for Twilio inbound POSTs. Outgoing conversation messages supply this same URL for status callbacks. Do not add a query string.
5. Deploy the portal. Check in-app messaging and opt-out while SMS is still off.

## Controlled delivery test

Only use an approved test phone and a dedicated test resident with no shared lease. A real test can incur carrier fees. Set TENANT_SMS_PILOT_PHONE in international format on Supabase. The account holder must opt in with that same saved number. The conversation path needs both TWILIO_ENABLED and TENANT_SMS_ENABLED on Supabase, plus VITE_TENANT_SMS_ENABLED in the portal build. Leave Vercel tenant alerts disabled for this test.

Send one explicitly selected text from Messages and confirm receipt, delivery status, reply routing, STOP and a blocked follow-up. START clears the phone block but the resident must opt in again in Modus. Verify a phone change revokes consent and a different tenant cannot receive texts. Switch TENANT_SMS_ENABLED off again. Check the provider log for pending messages.

Vercel tenant alerts require SMS_ENABLED, TENANT_SMS_ENABLED and the exact pilot phone on Vercel in addition to the Twilio credentials. They use the service-only sms_destination check. The pilot phone restriction also applies to these alerts. Blank pilot numbers block tenant sending.

Before expanding beyond one number, verify phone ownership, review consent retention and tenant disclosures, and test carrier delivery and error handling on a real device. Shared lease conversations stay in-app. Do not remove the pilot restriction as a routine deployment step.
