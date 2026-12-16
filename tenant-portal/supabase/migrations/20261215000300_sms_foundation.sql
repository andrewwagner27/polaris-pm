-- Upgrades installs that have the first Twilio migration but no consent columns.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS sms_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_consent_method text;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sms_request_key text,
  DROP CONSTRAINT IF EXISTS messages_sms_delivery_status_check;
ALTER TABLE public.messages ADD CONSTRAINT messages_sms_delivery_status_check
  CHECK (sms_delivery_status IN ('pending','disabled','opted_out','queued','sending','sent','delivered','undelivered','failed'));
CREATE UNIQUE INDEX IF NOT EXISTS messages_sms_request_once
  ON public.messages(sender_id,tenant_id,sms_request_key) WHERE sms_request_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sms_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  actor_id uuid, phone_e164 text, enabled boolean NOT NULL,
  method text NOT NULL, terms_version text NOT NULL DEFAULT 'resident-sms-v1',
  recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sms_consent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sms_consent_events FROM PUBLIC,anon,authenticated;
GRANT SELECT, INSERT ON public.sms_consent_events TO service_role;

CREATE OR REPLACE FUNCTION public.sms_us_phone(p_phone text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT CASE WHEN p_phone ~ '^[ +()0-9.-]+$' AND digits ~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$'
    THEN '+1'||right(digits,10) END
  FROM (SELECT regexp_replace(p_phone,'[^0-9]','','g') digits) d
$$;

-- Only assign a routing number after explicit consent. Never infer it from a contact number.
CREATE OR REPLACE FUNCTION public.sms_reset_contact()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF public.sms_us_phone(NEW.phone) IS DISTINCT FROM public.sms_us_phone(OLD.phone)
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.archived IS TRUE THEN
    NEW.phone_e164 := NULL;
    IF OLD.sms_consent THEN
      NEW.sms_consent := false;
      NEW.sms_consent_method := 'contact-change';
      NEW.sms_consent_at := now();
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_sms_reset_contact ON public.tenants;
CREATE TRIGGER zz_sms_reset_contact BEFORE UPDATE OF phone,user_id,archived ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.sms_reset_contact();

CREATE OR REPLACE FUNCTION public.sms_audit_consent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.sms_consent_events(tenant_id,actor_id,phone_e164,enabled,method)
  VALUES (NEW.id,auth.uid(),coalesce(NEW.phone_e164,OLD.phone_e164),NEW.sms_consent,coalesce(NEW.sms_consent_method,'unknown'));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sms_audit_consent ON public.tenants;
CREATE TRIGGER sms_audit_consent AFTER UPDATE ON public.tenants
  FOR EACH ROW WHEN (OLD.sms_consent IS DISTINCT FROM NEW.sms_consent)
  EXECUTE FUNCTION public.sms_audit_consent();

CREATE OR REPLACE FUNCTION public.set_my_sms_consent(p_tenant uuid,p_enabled boolean,p_phone text,p_method text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE resident public.tenants; destination text;
BEGIN
  SELECT * INTO STRICT resident FROM public.tenants
    WHERE id=p_tenant AND user_id=auth.uid() AND NOT coalesce(archived,false) FOR UPDATE;
  IF p_enabled IS NULL OR p_method IS NULL OR p_method NOT IN ('onboarding','tenant-settings') THEN
    RAISE EXCEPTION 'Invalid preference';
  END IF;
  destination := public.sms_us_phone(resident.phone);
  IF p_enabled THEN
    IF destination IS NULL OR destination IS DISTINCT FROM public.sms_us_phone(p_phone) THEN
      RAISE EXCEPTION 'Save a valid mobile number before opting in';
    END IF;
    IF public.sms_is_opted_out(destination) IS NOT FALSE THEN
      RAISE EXCEPTION 'Reply START before opting in again';
    END IF;
    IF EXISTS(SELECT FROM public.tenants t WHERE t.id<>p_tenant AND NOT coalesce(t.archived,false)
        AND public.sms_us_phone(t.phone)=destination) THEN
      RAISE EXCEPTION 'A unique mobile number is required';
    END IF;
  END IF;
  UPDATE public.tenants SET sms_consent=p_enabled, sms_consent_at=now(),
    sms_consent_method=p_method, phone_e164=CASE WHEN p_enabled THEN destination END
    WHERE id=p_tenant;
  RETURN p_enabled;
END $$;
REVOKE ALL ON FUNCTION public.set_my_sms_consent(uuid,boolean,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_my_sms_consent(uuid,boolean,text,text) TO authenticated;

-- START lifts a carrier block only. It never grants portal consent.
CREATE OR REPLACE FUNCTION public.sms_record_opt_in(p_phone text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  UPDATE public.sms_opt_outs SET opted_in_at=now() WHERE phone_e164=p_phone AND opted_in_at IS NULL
$$;
CREATE OR REPLACE FUNCTION public.sms_record_opt_out(p_phone text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.sms_opt_outs(phone_e164) VALUES(p_phone)
    ON CONFLICT(phone_e164) DO UPDATE SET opted_out_at=now(),opted_in_at=NULL;
  UPDATE public.tenants SET sms_consent=false,phone_e164=NULL,sms_consent_at=now(),sms_consent_method='sms-stop'
    WHERE phone_e164=p_phone;
END $$;

-- A shared or ambiguous number must not route private text to the wrong resident.
CREATE OR REPLACE FUNCTION public.sms_destination(p_tenant uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT t.phone_e164 FROM public.tenants t
  WHERE t.id=p_tenant AND t.user_id IS NOT NULL AND NOT coalesce(t.archived,false)
    AND t.status='active' AND t.sms_consent AND t.sms_consent_at IS NOT NULL
    AND t.phone_e164=public.sms_us_phone(t.phone)
    AND public.sms_is_opted_out(t.phone_e164) IS FALSE
    AND NOT EXISTS(SELECT FROM public.tenants other WHERE other.id<>t.id AND NOT coalesce(other.archived,false)
      AND public.sms_us_phone(other.phone)=t.phone_e164)
$$;
REVOKE ALL ON FUNCTION public.sms_destination(uuid), public.sms_record_opt_in(text),
  public.sms_record_opt_out(text),public.tenant_by_phone(text),public.sms_is_opted_out(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sms_destination(uuid), public.sms_record_opt_in(text),
  public.sms_record_opt_out(text),public.tenant_by_phone(text),public.sms_is_opted_out(text) TO service_role;
