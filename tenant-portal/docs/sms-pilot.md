# Modus notifications · Release and rollback

This release is staged. The database starts with no configuration, no recipients and no scheduled job. Never use the former send-sms endpoint for a test. It returns HTTP 410. No contractor SMS or payment-failure texts are part of the program.

## Offline checks

- Run `node --test tests/sms*.test.mjs tests/send-sms.test.mjs tests/twilio-webhook.test.mjs` on Node 24. PGlite runs the actual queue migration against synthetic application tables and simulated dependency functions. Provider calls are mocked.
- Run `node e2e/sms-preview.mjs --capture` to refresh the fictional resident and owner screens. Remove the capture switch for checks only.
- Review [the submission worksheet](twilio-registration-draft.md) and [proof page](sms-review/consent.html). Compare the screens to a staged build.

## Deployment in the off state

1. Check owner identity, verified US mobile, property owner_email mapping, sender, consent, provider agreements and approved legal copy. Resolve pending company policy questions before publishing. Do not put real phone numbers or secrets in this repo.
2. Set MODUS_ALERT_MODE=off on Supabase and Vercel. Set TENANT_SMS_ENABLED=false in both, TWILIO_ENABLED=false in Supabase. Keep SMS_ENABLED=false and VITE_TENANT_SMS_ENABLED unset. Audit separate emergency SMS configuration to avoid duplicates. Do not disable an active emergency process without replacement. Emergency notifications are separate from this campaign.
3. Apply 20261217000100_notification_outbox.sql after the consent, lease and ledger prerequisites. Verify the migration and sender mapping in staging. Deploy twilio-webhook, send-sms and dispatch-alerts with supabase/config.toml. The last two public webhook/cron handlers use signature and secret authentication respectively. Never disable verification on the other functions.
4. As database administrator, bind exactly one verified owner by parameterized insert into modus_alerts.config(owner_id,phone). Use the matching auth UUID and verified E.164 phone. Do not set consent_at, tested_at or live mode. Leave mode off. Verify the designated owner sees the correct last four and an unchecked preference. No consent by configuration.
5. Deploy the portal. Only after legal approval, supply MODUS_APPROVED_POLICY_DATE in YYYY-MM-DD format on the production build to publish the reviewed fragments and the four consent evidence assets. Verify the three public URLs in the worksheet signed out, including the images, before filing. Do not publish any other review documents. Use the approved LLC brand and verify the Messaging Service has the correct number. Configure provider-managed STOP, START and HELP and the signed incoming URL ending /functions/v1/twilio-webhook. Do not configure a support auto-reply. Record the decision and campaign ID after filing.

## Owner-only test after approval

1. Confirm approval and number association. Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, MODUS_OWNER_ID and LANDLORD_PHONE in Supabase. The last two must match the database binding. Use a new high-entropy ALERT_CRON_SECRET of at least 32 random bytes. Store it as modus_alert_secret in Vault and the matching project dispatch-alerts HTTPS function URL as modus_alert_url. Install [the optional schedule](sms-review/schedule.sql) once. Check cron and pg_net access controls. The worker never accepts phone numbers, templates or recipients from a request body.
2. Set MODUS_ALERT_MODE=pilot and TWILIO_ENABLED=true in Supabase only. **Leave TENANT_SMS_ENABLED=false.** Set the single database row to mode pilot. No resident events are collected in this mode.
3. Owner opens Settings → Tenant texting, verifies last four, opts in and requests one test. The database permits one request per UTC clock hour. Verify receipt on the handset, the signed delivered callback and the dashboard. If uncertain, inspect the provider log before any retry. An ordinary reply should never enter Messages. Test HELP, STOP and START. START must not re-enroll. Opt in again in Settings. Verify delivery, costs and opt-out records before any further decision.
4. Return to off after testing. No automatic rollout. Tenant delivery requires separate owner authorization, a successful pilot receipt, database live mode, Supabase MODUS_ALERT_MODE=live, TWILIO_ENABLED=true and TENANT_SMS_ENABLED=true. Vercel legacy texting stays off. Verify scope and alerts on staging before rollout.

## Operations

- Worker runs every minute and claims at most 25 recent jobs per invocation. Uncertain or interrupted claims are not retried automatically. Review claimed, unknown and failed records using the private job ID, provider SID and delivery log. No bodies or tenant phones in the queue. Alerts expire after 15 minutes.
- Resident message alerts group within five minutes. Rent checks run during 10 a.m. Eastern using today's open rent lines, excluding pending, ambiguous or inactive accounts. Maintenance updates use status, scheduling and visible comments. New resident messages and tickets and resident comments go to the designated owner only. Private assistant and internal notes are excluded. Contractors continue receiving existing work-order email.
- To stop, set mode off on the database row and dispatcher and disable TWILIO_ENABLED and TENANT_SMS_ENABLED. Unschedule the job as shown in schedule.sql. A request already accepted by Twilio cannot be recalled. Preserve opt-outs and evidence. No automatic record deletion is installed.
