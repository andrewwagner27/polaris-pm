BEGIN;

-- Required by the ON CONFLICT target when verification is retried.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_payment_methods_stripe_method_uidx
  ON public.tenant_payment_methods (stripe_payment_method_id);

CREATE TABLE public.tenant_bank_setup_attempts (
  stripe_setup_intent_id text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL,
  stage text NOT NULL DEFAULT 'bank_collection',
  created_at timestamptz NOT NULL DEFAULT now(),
  finalized_at timestamptz
);
CREATE INDEX tenant_bank_setup_recent ON public.tenant_bank_setup_attempts (tenant_id, user_id, created_at DESC)
  WHERE finalized_at IS NULL;
ALTER TABLE public.tenant_bank_setup_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_bank_setup_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.tenant_bank_setup_attempts TO service_role;

-- The Edge Function checks Stripe's verified state, ownership and ACH mandate before calling this.
CREATE FUNCTION public.save_verified_tenant_bank(
  p_intent text, p_tenant uuid, p_user uuid, p_customer text, p_method text, p_bank text, p_last4 text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  attempt public.tenant_bank_setup_attempts;
  method public.tenant_payment_methods;
BEGIN
  SELECT * INTO STRICT attempt FROM public.tenant_bank_setup_attempts
    WHERE stripe_setup_intent_id = p_intent AND tenant_id = p_tenant
      AND user_id = p_user AND stripe_customer_id = p_customer FOR UPDATE;
  PERFORM 1 FROM public.tenants WHERE id = p_tenant AND user_id = p_user FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tenant access changed'; END IF;

  IF attempt.finalized_at IS NULL THEN
    INSERT INTO public.tenant_payment_methods
      (tenant_id, stripe_customer_id, stripe_payment_method_id, bank_name, last4, status)
      VALUES (p_tenant, p_customer, p_method, p_bank, p_last4, 'active')
      ON CONFLICT (stripe_payment_method_id) DO NOTHING;

    IF NOT EXISTS (SELECT 1 FROM public.tenant_payment_methods
      WHERE stripe_payment_method_id = p_method AND tenant_id = p_tenant AND stripe_customer_id = p_customer)
    THEN RAISE EXCEPTION 'Payment method belongs to another account'; END IF;

    UPDATE public.tenant_bank_setup_attempts SET finalized_at = now(), stage = 'saved'
      WHERE stripe_setup_intent_id = p_intent;
  END IF;

  SELECT * INTO method FROM public.tenant_payment_methods
    WHERE tenant_id = p_tenant AND stripe_customer_id = p_customer
      AND stripe_payment_method_id = p_method AND status = 'active';
  RETURN CASE WHEN method.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', method.id, 'tenant_id', method.tenant_id, 'stripe_customer_id', method.stripe_customer_id,
    'stripe_payment_method_id', method.stripe_payment_method_id, 'bank_name', method.bank_name,
    'last4', method.last4, 'status', method.status) END;
END;
$$;
REVOKE ALL ON FUNCTION public.save_verified_tenant_bank(text,uuid,uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_verified_tenant_bank(text,uuid,uuid,text,text,text,text) TO service_role;
COMMIT;
