-- ROLLBACK for STAGED_20261203000100_acquire_payment_token_fix.sql
-- Restores BOTH pre-fix overloads and their original grants (including the exposed
-- PUBLIC/anon/authenticated EXECUTE on the 3-arg form). Use only to undo a failed deploy.
BEGIN;
DROP FUNCTION IF EXISTS public.acquire_payment_token(uuid, text, uuid);
CREATE OR REPLACE FUNCTION public.acquire_payment_token(p_tenant uuid, p_context text)
 RETURNS TABLE(token text, context text, is_new boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH expire AS (
    UPDATE payment_idempotency_tokens
    SET status = 'failed'
    WHERE tenant_id = p_tenant AND status = 'pending' AND expires_at <= now()
  ),
  ins AS (
    INSERT INTO payment_idempotency_tokens(tenant_id, context)
    VALUES (p_tenant, p_context)
    ON CONFLICT (tenant_id) WHERE (status = 'pending')
    DO NOTHING
    RETURNING id AS token, context, true AS is_new
  )
  SELECT token, context, is_new FROM ins
  UNION ALL
  SELECT pit.id, pit.context, false
  FROM payment_idempotency_tokens pit
  WHERE pit.tenant_id = p_tenant AND pit.status = 'pending'
    AND NOT EXISTS (SELECT 1 FROM ins)
  LIMIT 1;
$function$

;
CREATE OR REPLACE FUNCTION public.acquire_payment_token(p_tenant uuid, p_context text, p_lease_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(token text, context text, is_new boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_lease_id IS NOT NULL THEN
    -- Lease-level token: conflict on the lease_id partial index.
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
    -- Tenant-level token: original behaviour.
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
REVOKE ALL ON FUNCTION public.acquire_payment_token(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_payment_token(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.acquire_payment_token(uuid, text, uuid) TO PUBLIC, anon, authenticated, service_role;
COMMIT;
