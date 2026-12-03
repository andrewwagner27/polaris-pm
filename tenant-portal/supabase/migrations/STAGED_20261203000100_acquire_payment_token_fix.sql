-- =============================================================================
-- STAGED (NOT APPLIED) — acquire_payment_token: one function, expiry, service-role only
-- Prepared: 2026-12-03 overnight QA.  Requires owner approval before production.
--
-- 20261201000000_lease_financial_boundary.sql used CREATE OR REPLACE with a NEW
-- signature (uuid, text, uuid).  Postgres treats that as a second overload, not a
-- replacement.  Verified against a local Postgres + PostgREST v12 built from the
-- repo migrations:
--
--   1. PGRST203 for tenants without a lease.  create-payment-intent omits
--      p_lease_id when the tenant has no lease_tenants row; PostgREST cannot
--      choose between (uuid,text) and (uuid,text,uuid DEFAULT NULL) and returns
--      PGRST203, so the tenant sees "Could not secure a payment slot".  No code
--      path creates lease rows for tenants added after 2026-12-01, so every newly
--      onboarded tenant is affected.
--   2. Expired lease tokens never expire.  The 3-arg body dropped the expiry step
--      added by 20261121000000_fix_idempotency_expiry.sql.  A payment attempt that
--      dies after acquiring a lease token (timeout, unreadable Stripe response)
--      blocks online rent for the whole lease indefinitely instead of 48 hours.
--   3. Callable by anon/authenticated.  The new overload was only GRANTed to
--      service_role; nothing REVOKEd the default EXECUTE from PUBLIC/anon/
--      authenticated.  With the public anon key anyone could create a pending
--      token for any tenant/lease (blocking payments, permanently given #2) and
--      read back an existing token's context (tenant id, payment method id,
--      amount).
--
-- FIX: drop the 2-arg overload; one 3-arg function (p_lease_id DEFAULT NULL keeps
--   the 2-arg call shape working); expire stale pending tokens for the tenant AND
--   the lease before inserting; EXECUTE for service_role only.
--   create-payment-intent needs no change.
--
-- Rollback: re-run SECTION 4 + the acquire_payment_token GRANT of
--   20261201000000_lease_financial_boundary.sql and 20261121000000_fix_idempotency_expiry.sql.
-- =============================================================================
BEGIN;

DROP FUNCTION IF EXISTS public.acquire_payment_token(uuid, text);

CREATE OR REPLACE FUNCTION public.acquire_payment_token(
  p_tenant   uuid,
  p_context  text,
  p_lease_id uuid DEFAULT NULL
)
RETURNS TABLE(token text, context text, is_new boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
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
$$;

REVOKE ALL ON FUNCTION public.acquire_payment_token(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.acquire_payment_token(uuid, text, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_payment_token(uuid, text, uuid) TO service_role;

COMMIT;
