-- Migration: 20261211000001_sms_consent
-- Adds explicit SMS opt-in consent field to tenants.
-- phone_e164 alone is NOT sufficient to authorize outbound SMS; sms_consent must
-- be TRUE (set during tenant onboarding or explicit opt-in flow) before send-sms
-- will transmit via Twilio.
--
-- TCPA: prior express written consent required for marketing SMS; transactional
-- messages (rent reminders, maintenance updates) still require clear opt-in.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS sms_consent        boolean    NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_consent_at     timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_method text;        -- 'onboarding' | 'explicit_opt_in' | 'landlord_set'

COMMENT ON COLUMN public.tenants.sms_consent IS
  'TRUE only after tenant has explicitly opted in to SMS. Required before outbound SMS is sent.';
COMMENT ON COLUMN public.tenants.sms_consent_at IS
  'Timestamp when consent was recorded (for TCPA audit trail).';
COMMENT ON COLUMN public.tenants.sms_consent_method IS
  'How consent was captured: onboarding, explicit_opt_in, or landlord_set.';

-- Back-fill: existing tenants with phone_e164 are NOT auto-consented.
-- Owner must collect consent before activating TWILIO_ENABLED.

-- Migration record
INSERT INTO supabase_migrations.schema_migrations (version)
VALUES ('20261211000001')
ON CONFLICT DO NOTHING;

-- Rollback:
-- ALTER TABLE public.tenants DROP COLUMN IF EXISTS sms_consent;
-- ALTER TABLE public.tenants DROP COLUMN IF EXISTS sms_consent_at;
-- ALTER TABLE public.tenants DROP COLUMN IF EXISTS sms_consent_method;
