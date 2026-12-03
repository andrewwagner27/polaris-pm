-- =============================================================================
-- READ-ONLY preflight + reconciliation for the two STAGED_20261203 migrations.
-- Run in the Supabase SQL editor (production). Every statement is a SELECT inside a
-- READ ONLY transaction that is rolled back. Nothing is written.
-- Send back the result grids (no secrets appear in them).
-- =============================================================================
BEGIN TRANSACTION READ ONLY;

-- 1. Production function fingerprints. Expected values (from a database built from the
--    repo migrations through 20261201000000_lease_financial_boundary.sql):
--      a2_tenant_ledger(uuid)                 d1dc7a4a22030521f1295d2330bf16fe
--      acquire_payment_token(uuid,text)       248153c290031890e600477297698d90
--      acquire_payment_token(uuid,text,uuid)  c7628f4ba4f79a4a58932c88f77b4e31
--    Any mismatch or missing row: STOP, do not apply; send the output.
SELECT p.oid::regprocedure AS function, md5(p.prosrc) AS body_md5, p.prosecdef AS security_definer,
       array_to_string(p.proacl, ',') AS acl
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('a2_tenant_ledger', 'acquire_payment_token')
 ORDER BY 1;

-- 2. Objects the migrations depend on (all must be true).
SELECT to_regclass('public.lease_tenants') IS NOT NULL               AS has_lease_tenants,
       to_regclass('public.payment_idempotency_tokens') IS NOT NULL  AS has_tokens,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
                 AND table_name='payment_idempotency_tokens' AND column_name='lease_id') AS tokens_have_lease_id,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
                 AND table_name='payments' AND column_name='lease_id')                   AS payments_have_lease_id,
       to_regprocedure('public.a2_receipts(date)') IS NOT NULL       AS has_a2_receipts,
       to_regprocedure('public.a2_open_charges_internal(date,uuid)') IS NOT NULL AS has_open_charges;

-- 3. Tokens the fix would act on: pending tokens already past expiry (released to 'failed' on the next
--    acquire call for that tenant/lease). Expected: 0 rows, or only rows you recognise as abandoned attempts.
SELECT id, tenant_id, lease_id, status, created_at, expires_at
  FROM payment_idempotency_tokens
 WHERE status = 'pending'
 ORDER BY created_at DESC;

-- 4. Leases with more than one tenant (the only rows whose ledger display changes).
SELECT lt.lease_id, l.start_date, l.end_date, array_agg(t.name ORDER BY t.name) AS tenants
  FROM lease_tenants lt JOIN leases l ON l.id = lt.lease_id JOIN tenants t ON t.id = lt.tenant_id
 GROUP BY lt.lease_id, l.start_date, l.end_date HAVING count(*) > 1;

-- 5. Tenants on more than one lease (edge case where co-tenant receipt pooling spans leases; expected 0).
SELECT tenant_id, count(*) FROM lease_tenants GROUP BY tenant_id HAVING count(*) > 1;

-- 6. Jaida reconciliation (read-only). Compare with the Stripe Dashboard PaymentIntent:
--    amount, status, application_fee_amount (expect 5%), transfer destination, metadata.tenant_id.
SELECT t.id AS tenant_id, t.name, t.unit_id, lt.lease_id
  FROM tenants t LEFT JOIN lease_tenants lt ON lt.tenant_id = t.id
 WHERE t.name ILIKE 'jaida%';

SELECT to_jsonb(p) - 'raw_event' AS payment   -- every column, whatever this schema has
  FROM payments p
 WHERE p.tenant_id IN (SELECT id FROM tenants WHERE name ILIKE 'jaida%')
    OR p.lease_id IN (SELECT lease_id FROM lease_tenants WHERE tenant_id IN (SELECT id FROM tenants WHERE name ILIKE 'jaida%'))
 ORDER BY p.created_at DESC;

SELECT to_jsonb(pit) - 'context' AS token   -- context holds the payment method id; omitted
  FROM payment_idempotency_tokens pit
 WHERE pit.tenant_id IN (SELECT id FROM tenants WHERE name ILIKE 'jaida%')
    OR pit.lease_id IN (SELECT lease_id FROM lease_tenants WHERE tenant_id IN (SELECT id FROM tenants WHERE name ILIKE 'jaida%'))
 ORDER BY pit.created_at DESC;

-- What each member of Jaida's lease is shown as payable right now (service-side calculation).
SELECT t.name, a2_pay_rent_internal(t.id) AS pay_rent
  FROM tenants t
 WHERE t.id IN (SELECT lt2.tenant_id FROM lease_tenants lt1 JOIN lease_tenants lt2 ON lt2.lease_id = lt1.lease_id
                 WHERE lt1.tenant_id IN (SELECT id FROM tenants WHERE name ILIKE 'jaida%'));

ROLLBACK;

-- =============================================================================
-- POST-DEPLOY verification (read-only), after applying both migrations:
--   a2_tenant_ledger(uuid)                 body_md5 7b4a49b057b515e4691262aea5f039df
--   acquire_payment_token(uuid,text,uuid)  body_md5 756e12167776b489784f12ad7f11f43d,
--       acl = postgres=X/postgres,service_role=X/postgres  (no anon / authenticated / PUBLIC "=X")
--   acquire_payment_token(uuid,text)       no longer present
-- Re-run query 1 above to confirm.
-- =============================================================================
