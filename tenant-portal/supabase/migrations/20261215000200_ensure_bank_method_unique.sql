-- Repair environments that applied the original ACH migration before its index was added.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_payment_methods_stripe_method_uidx
  ON public.tenant_payment_methods (stripe_payment_method_id);
