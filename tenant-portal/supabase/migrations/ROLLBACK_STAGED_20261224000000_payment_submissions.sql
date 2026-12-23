-- Puts back the payment-slot function that was live before STAGED_20261224000000_payment_submissions.sql.
-- Roll back the website and the create-payment-intent endpoint first: the new endpoint needs the functions removed here.
-- Stops if a payment is still unconfirmed, because the old function would free it after 48 hours.
begin;
do $$ begin
  if exists (select 1 from public.payment_idempotency_tokens where status = 'pending') then
    raise exception 'a payment is still unconfirmed; settle it first (Money page), then roll back';
  end if;
end $$;
drop function if exists public.payment_submissions_to_review(uuid);
drop function if exists public.my_unconfirmed_payment(uuid);
drop function if exists public.payment_submission_state(uuid, uuid, boolean);
drop function if exists public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text);
CREATE OR REPLACE FUNCTION public.acquire_payment_token(p_tenant uuid, p_context text, p_lease_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(token text, context text, is_new boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A slot left 'pending' by an attempt that never finished is released after
  -- expires_at (48 h), for the tenant and for the whole lease.
  UPDATE payment_idempotency_tokens pit
     SET status = 'failed'
   WHERE pit.status = 'pending'
     AND pit.expires_at <= now()
     AND (pit.tenant_id = p_tenant OR (p_lease_id IS NOT NULL AND pit.lease_id = p_lease_id));

  IF p_lease_id IS NOT NULL THEN
    RETURN QUERY
    WITH ins AS (
      INSERT INTO payment_idempotency_tokens (tenant_id, lease_id, context)
      VALUES (p_tenant, p_lease_id, p_context)
      ON CONFLICT (lease_id) WHERE (lease_id IS NOT NULL AND status = 'pending')
      DO NOTHING
      RETURNING id::text AS token, p_context AS context, true AS is_new
    )
    SELECT ins.token, ins.context, ins.is_new FROM ins
    UNION ALL
    SELECT pit.id::text, pit.context, false
      FROM payment_idempotency_tokens pit
     WHERE pit.lease_id = p_lease_id AND pit.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM ins)
    LIMIT 1;
  ELSE
    RETURN QUERY
    WITH ins AS (
      INSERT INTO payment_idempotency_tokens (tenant_id, context)
      VALUES (p_tenant, p_context)
      ON CONFLICT (tenant_id) WHERE (status = 'pending')
      DO NOTHING
      RETURNING id::text AS token, p_context AS context, true AS is_new
    )
    SELECT ins.token, ins.context, ins.is_new FROM ins
    UNION ALL
    SELECT pit.id::text, pit.context, false
      FROM payment_idempotency_tokens pit
     WHERE pit.tenant_id = p_tenant AND pit.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM ins)
    LIMIT 1;
  END IF;
END;
$function$

;
-- The added columns stay: they hold the history of how payments were settled, and the old function ignores them.
commit;
notify pgrst, 'reload schema';
