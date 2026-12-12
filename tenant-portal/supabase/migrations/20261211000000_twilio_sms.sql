-- =============================================================================
-- Migration: Twilio SMS integration
-- Sprint:    2026-12-11 overnight
-- Author:    Claude Code
--
-- PURPOSE
--   Adds SMS channel support to the Modus messages table and creates the
--   supporting sms_opt_outs table for TCPA/STOP compliance.
--   Integrates with existing messages/conversations architecture rather
--   than creating a separate messaging product.
--
-- DESIGN
--   • messages.source  : 'in_app' | 'sms' | 'email' — channel of origin
--   • messages.sms_message_sid : Twilio MessageSid for idempotency + status
--   • messages.sms_delivery_status : 'queued'|'sent'|'delivered'|'failed'|'undelivered'
--   • sms_opt_outs     : records STOP commands; honoured before every outbound send
--   • tenants.phone_e164 : normalised E.164 phone number for SMS routing
--
-- ROLLBACK
--   See ROLLBACK section at bottom of this file.
-- =============================================================================

BEGIN;

-- ============================================================
-- SECTION 1 — messages: add SMS columns
-- ============================================================

-- Channel of origin for the message
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'in_app'
    CHECK (source IN ('in_app','sms','email'));

-- Twilio MessageSid (inbound: from webhook; outbound: from API response)
-- Used as deduplication key so a repeated webhook doesn't create a duplicate.
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sms_message_sid text;

CREATE UNIQUE INDEX IF NOT EXISTS messages_sms_message_sid_uniq
  ON public.messages (sms_message_sid)
  WHERE sms_message_sid IS NOT NULL;

-- Delivery status as reported by Twilio status callback
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sms_delivery_status text
    CHECK (sms_delivery_status IN ('queued','sending','sent','delivered','undelivered','failed'));

-- ============================================================
-- SECTION 2 — tenants: E.164 phone normalisation column
-- ============================================================

-- Stored separately from the existing `phone` column (which may be in any format).
-- The Edge Function normalises to E.164 on insert.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS phone_e164 text
    CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+1[2-9][0-9]{9}$');

CREATE UNIQUE INDEX IF NOT EXISTS tenants_phone_e164_uniq
  ON public.tenants (phone_e164)
  WHERE phone_e164 IS NOT NULL;

-- ============================================================
-- SECTION 3 — sms_opt_outs
-- ============================================================

-- TCPA compliance: records STOP commands so we never re-send to opted-out numbers.
-- START commands remove the opt-out row (not soft-delete; Twilio handles START).
CREATE TABLE IF NOT EXISTS public.sms_opt_outs (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164  text        NOT NULL,
  opted_out_at timestamptz NOT NULL DEFAULT now(),
  opted_in_at  timestamptz,          -- set when START received
  UNIQUE (phone_e164)
);

CREATE INDEX IF NOT EXISTS sms_opt_outs_phone_idx ON public.sms_opt_outs (phone_e164);

-- RLS: opt-outs are managed only by SECURITY DEFINER functions; no direct client access
ALTER TABLE public.sms_opt_outs ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- SECTION 4 — sms_delivery_log
-- ============================================================

-- Append-only log of every Twilio status callback received.
-- Separate from messages so the log is immutable and messages rows are not
-- hammered by rapid status transitions (queued → sent → delivered).
CREATE TABLE IF NOT EXISTS public.sms_delivery_log (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  message_sid     text        NOT NULL,
  status          text        NOT NULL,
  error_code      text,
  error_message   text,
  received_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sms_delivery_log_sid_idx ON public.sms_delivery_log (message_sid, received_at DESC);

ALTER TABLE public.sms_delivery_log ENABLE ROW LEVEL SECURITY;

-- Only service role (Edge Functions) can insert; nobody can update or delete
CREATE POLICY "service role only insert"
  ON public.sms_delivery_log FOR INSERT
  TO service_role WITH CHECK (true);

CREATE POLICY "landlord can read delivery log"
  ON public.sms_delivery_log FOR SELECT
  USING (is_landlord());

-- ============================================================
-- SECTION 5 — Helper functions (SECURITY DEFINER)
-- ============================================================

-- Look up the tenant whose phone_e164 matches the inbound From number.
-- Used by the twilio-webhook Edge Function to route inbound SMS to the right
-- conversation (tenant → landlord message thread).
CREATE OR REPLACE FUNCTION public.tenant_by_phone(p_phone text)
RETURNS TABLE(tenant_id uuid, landlord_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id AS tenant_id,
         (SELECT u.id FROM auth.users u
            JOIN properties p ON p.owner_email = u.email
            JOIN units un ON un.property_id = p.id
           WHERE un.id = t.unit_id LIMIT 1) AS landlord_id
  FROM tenants t
  WHERE t.phone_e164 = p_phone
    AND NOT coalesce(t.archived, false)
  LIMIT 1;
$$;

-- Check if a phone number has opted out of SMS
CREATE OR REPLACE FUNCTION public.sms_is_opted_out(p_phone text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM sms_opt_outs
    WHERE phone_e164 = p_phone
      AND opted_in_at IS NULL  -- not restarted
  );
$$;

-- Record an opt-out (STOP command received)
CREATE OR REPLACE FUNCTION public.sms_record_opt_out(p_phone text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO sms_opt_outs (phone_e164)
  VALUES (p_phone)
  ON CONFLICT (phone_e164) DO UPDATE SET opted_out_at = now(), opted_in_at = NULL;
  -- Sync to tenants.sms_consent so send-sms enforcement stays in step
  UPDATE tenants
  SET sms_consent = false,
      sms_consent_at = now(),
      sms_consent_method = 'sms-stop'
  WHERE phone_e164 = p_phone;
END $$;

-- Record opt-in (START command received)
CREATE OR REPLACE FUNCTION public.sms_record_opt_in(p_phone text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE sms_opt_outs SET opted_in_at = now() WHERE phone_e164 = p_phone;
  -- Sync to tenants.sms_consent so send-sms enforcement stays in step
  UPDATE tenants
  SET sms_consent = true,
      sms_consent_at = now(),
      sms_consent_method = 'sms-start'
  WHERE phone_e164 = p_phone;
END $$;

-- ============================================================
-- SECTION 6 — Migration record
-- ============================================================

INSERT INTO supabase_migrations.schema_migrations (version)
VALUES ('20261211000000')
ON CONFLICT DO NOTHING;

COMMIT;

-- =============================================================================
-- ROLLBACK
-- =============================================================================
-- BEGIN;
-- DROP TABLE IF EXISTS public.sms_delivery_log;
-- DROP TABLE IF EXISTS public.sms_opt_outs;
-- DROP FUNCTION IF EXISTS public.sms_record_opt_in(text);
-- DROP FUNCTION IF EXISTS public.sms_record_opt_out(text);
-- DROP FUNCTION IF EXISTS public.sms_is_opted_out(text);
-- DROP FUNCTION IF EXISTS public.tenant_by_phone(text);
-- ALTER TABLE public.tenants DROP COLUMN IF EXISTS phone_e164;
-- ALTER TABLE public.messages DROP COLUMN IF EXISTS sms_delivery_status;
-- ALTER TABLE public.messages DROP COLUMN IF EXISTS sms_message_sid;
-- ALTER TABLE public.messages DROP COLUMN IF EXISTS source;
-- DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261211000000';
-- COMMIT;
