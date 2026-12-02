-- Migration: 0002_lease_financial_summary_rpc.sql
-- Creates get_lease_financial_summary(): a SECURITY DEFINER RPC that returns a complete
-- financial summary for a single lease, using the existing A2 accounting engine.
--
-- Why SECURITY DEFINER:
--   a2_tenant_balances and other A2 functions are RLS-scoped. When called via the service-role
--   key (backend / API routes), they return empty results because no auth.uid() is set.
--   SECURITY DEFINER runs with the function owner's privileges, bypassing RLS. The function
--   therefore MUST enforce its own authorization explicitly — it does so via is_landlord() and
--   by verifying the caller is a tenant on this lease before exposing any data.
--
-- Security controls:
--   1. SET search_path = public, pg_temp — prevents schema injection attacks.
--   2. Caller MUST be landlord OR a tenant on this lease (checked before any data access).
--   3. No cross-organization or cross-lease data is returned (lease_id filter is strict).
--   4. Function is owned by postgres; granted only to authenticated role.
--   5. SECURITY DEFINER does not make admin writes possible — function is read-only.
--
-- AUTHORIZATION: Required before applying to production.
-- ROLLBACK: DROP FUNCTION IF EXISTS get_lease_financial_summary(uuid, date);
-- DEPENDS ON: 0001_create_leases_lease_tenants.sql

CREATE OR REPLACE FUNCTION get_lease_financial_summary(
  p_lease_id uuid,
  p_as_of    date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_as_of          date     := COALESCE(p_as_of, a2_today());
  v_caller_uid     uuid     := auth.uid();
  v_is_landlord    boolean  := is_landlord();
  v_is_service     boolean  := a2_is_service();
  v_is_authorized  boolean  := false;
  v_lease          record;
  v_members        jsonb    := '[]'::jsonb;
  v_charges        jsonb    := '[]'::jsonb;
  v_payments_sum   jsonb    := '{}'::jsonb;
  v_standing       text;
  v_balance_cents  bigint   := 0;
  v_open_cents     bigint   := 0;
  v_credit_cents   bigint   := 0;
  v_pending_cents  bigint   := 0;
  v_failed_cnt     integer  := 0;
BEGIN
  -- ── Authorization ──────────────────────────────────────────────────────────
  -- Landlords and service-role callers (backend cron jobs) have full access.
  -- Tenants may only access leases they are party to.
  IF v_is_landlord OR v_is_service THEN
    v_is_authorized := true;
  ELSIF v_caller_uid IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM lease_tenants lt
        JOIN tenants t ON t.id = lt.tenant_id
       WHERE lt.lease_id = p_lease_id
         AND t.user_id = v_caller_uid
    ) INTO v_is_authorized;
  END IF;

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ── Lease metadata ─────────────────────────────────────────────────────────
  SELECT
    l.id, l.status, l.start_date, l.end_date, l.rent_amount,
    u.id AS unit_id, u.unit_number, u.rent_amount AS unit_rent,
    p.id AS property_id, p.name AS property_name
  INTO v_lease
  FROM leases l
  JOIN units u ON u.id = l.unit_id
  JOIN properties p ON p.id = u.property_id
  WHERE l.id = p_lease_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lease not found' USING ERRCODE = 'no_data_found';
  END IF;

  -- ── Lease members ─────────────────────────────────────────────────────────
  SELECT jsonb_agg(jsonb_build_object(
    'tenant_id', t.id,
    'name',      t.name,
    'email',     t.email
  ) ORDER BY t.name)
  INTO v_members
  FROM lease_tenants lt
  JOIN tenants t ON t.id = lt.tenant_id
  WHERE lt.lease_id = p_lease_id;

  v_members := COALESCE(v_members, '[]'::jsonb);

  -- ── Open charges (from A2) ─────────────────────────────────────────────────
  -- Sum open charges across all tenants on this lease.
  WITH lease_member_ids AS (
    SELECT tenant_id FROM lease_tenants WHERE lease_id = p_lease_id
  ),
  charges AS (
    SELECT
      oc.charge_id, oc.category, oc.period, oc.due_date,
      oc.amount_cents, oc.applied_cents, oc.open_cents, oc.days_past_due, oc.memo
    FROM lease_member_ids m
    CROSS JOIN LATERAL a2_open_charges(m.tenant_id, v_as_of) oc
  )
  SELECT
    jsonb_agg(jsonb_build_object(
      'charge_id',     charge_id,
      'category',      category,
      'period',        period,
      'due_date',      due_date,
      'amount_cents',  amount_cents,
      'applied_cents', applied_cents,
      'open_cents',    open_cents,
      'days_past_due', days_past_due,
      'memo',          memo
    ) ORDER BY due_date, category),
    SUM(open_cents)
  INTO v_charges, v_open_cents
  FROM charges;

  v_charges    := COALESCE(v_charges, '[]'::jsonb);
  v_open_cents := COALESCE(v_open_cents, 0);

  -- ── Balances (from A2) ────────────────────────────────────────────────────
  -- Sum authoritative balances across all tenants on this lease.
  WITH lease_member_ids AS (
    SELECT tenant_id FROM lease_tenants WHERE lease_id = p_lease_id
  ),
  balances AS (
    SELECT bal.balance_cents, bal.credit_cents, bal.open_cents
    FROM lease_member_ids m
    CROSS JOIN LATERAL (
      SELECT SUM(b.balance_cents) AS balance_cents,
             SUM(b.credit_cents)  AS credit_cents,
             SUM(b.open_cents)    AS open_cents
      FROM a2_tenant_balances(v_as_of, 'tenant', m.tenant_id) b
    ) bal
  )
  SELECT
    SUM(balance_cents),
    SUM(credit_cents)
  INTO v_balance_cents, v_credit_cents
  FROM balances;

  v_balance_cents := COALESCE(v_balance_cents, 0);
  v_credit_cents  := COALESCE(v_credit_cents,  0);

  -- ── Pending and failed payments ──────────────────────────────────────────
  SELECT
    COALESCE(SUM(CASE WHEN p.status = 'pending' THEN p.amount_cents ELSE 0 END), 0),
    COUNT(CASE WHEN p.status IN ('failed', 'returned') THEN 1 END)
  INTO v_pending_cents, v_failed_cnt
  FROM payments p
  WHERE p.lease_id = p_lease_id
    AND p.voided_at IS NULL
    AND p.status IN ('pending', 'failed', 'returned');

  -- ── Financial standing ───────────────────────────────────────────────────
  v_standing := CASE
    WHEN v_balance_cents > 0 AND v_pending_cents >= v_balance_cents THEN 'processing'
    WHEN v_balance_cents > 0 THEN 'balance_due'
    WHEN v_balance_cents < 0 THEN 'credit'
    WHEN v_balance_cents = 0 THEN 'current'
    ELSE 'unknown'
  END;

  -- ── Result ────────────────────────────────────────────────────────────────
  RETURN jsonb_build_object(
    'lease_id',         p_lease_id,
    'as_of',            v_as_of,
    'status',           v_lease.status,
    'start_date',       v_lease.start_date,
    'end_date',         v_lease.end_date,
    'unit_id',          v_lease.unit_id,
    'unit_number',      v_lease.unit_number,
    'property_id',      v_lease.property_id,
    'property_name',    v_lease.property_name,
    'rent_amount',      COALESCE(v_lease.rent_amount, v_lease.unit_rent),
    'members',          v_members,
    'open_charges',     v_charges,
    'balance_cents',    v_balance_cents,
    'open_cents',       v_open_cents,
    'credit_cents',     v_credit_cents,
    'pending_cents',    v_pending_cents,
    'failed_count',     v_failed_cnt,
    'standing',         v_standing,
    'is_delinquent',    (v_balance_cents > 0 AND v_pending_cents < v_balance_cents)
  );

EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE;
  WHEN no_data_found THEN
    RAISE;
  WHEN others THEN
    RAISE WARNING '[get_lease_financial_summary] unexpected error: %', SQLERRM;
    RETURN NULL;
END; $$;

-- Grant to authenticated users only; revoke from public.
REVOKE ALL ON FUNCTION get_lease_financial_summary(uuid, date) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION get_lease_financial_summary(uuid, date) TO authenticated;

COMMENT ON FUNCTION get_lease_financial_summary IS
  'Returns authoritative financial summary for a lease using the A2 accounting engine. '
  'SECURITY DEFINER to allow A2 RPCs to run with owner privileges. '
  'Caller must be landlord, service role, or a tenant party to this lease.';
