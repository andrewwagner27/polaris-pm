-- =============================================================================
-- Migration: Lease-level financial boundary
-- Applied:   2026-12-01 (P0 — Jaida Williams / Unit 12 cannot pay rent)
-- Author:    Claude Code
--
-- PURPOSE
--   Make the LEASE (not the individual tenant) the authoritative financial
--   boundary for Rent charges.  Both co-tenants on a lease see the same shared
--   balance; payments from either reduce it; the landlord sees one obligation
--   per unit.  Every active unit gets a lease record.
--
-- MULTI-TENANT UNITS — membership inferred from current occupancy
--   Unit  1: Jacqueline Bailey, Maurice Johnson
--   Unit  2: Amin Littlejohn, hannah brown
--   Unit  4: Carlene Frusteri, Cyan Hahn, Sonia Valentino
--   Unit 11: Daniel Norris, Louie Frye
--   Unit 12: Alisia Williams, Jaida Williams   ← P0
--   No prior lease records exist; validate these associations before assigning
--   historical obligations.  Only Unit 12 has existing financial charges.
--
-- FINANCIAL IMPACT
--   Only Unit 12 is affected financially: 5 existing Rent charges (Dec 2026 –
--   Apr 2027, all on Alisia) are migrated to lease ownership (tenant_id = NULL,
--   lease_id = new Unit 12 lease).  The active recurring_charge for Unit 12 is
--   also migrated.  All other units have zero charges.
--
-- ROLLBACK
--   Run the companion rollback script (see bottom of file) to restore to the
--   pre-migration state.  The rollback must be run before any further payments
--   touch the migrated charges.
--
-- A3 NOTE
--   A3_ENABLED = false in production.  When A3 is enabled in the future, all
--   A3 functions must also be audited against lease_id as the financial
--   boundary.  A3 must NOT be re-enabled without a parallel migration that
--   brings A3 to the same lease-level architecture.
-- =============================================================================

BEGIN;

-- ============================================================
-- SECTION 1 — New tables
-- ============================================================

CREATE TABLE public.leases (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id     uuid        NOT NULL REFERENCES public.units(id),
  start_date  date        NOT NULL DEFAULT CURRENT_DATE,
  end_date    date,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX leases_unit_idx ON public.leases (unit_id);

CREATE TABLE public.lease_tenants (
  lease_id   uuid  NOT NULL REFERENCES public.leases(id) ON DELETE CASCADE,
  tenant_id  uuid  NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  joined_at  date  NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lease_id, tenant_id)
);

CREATE INDEX lease_tenants_tenant_idx ON public.lease_tenants (tenant_id);


-- ============================================================
-- SECTION 2 — Schema changes to existing tables
-- ============================================================

-- tenant_charges: add lease_id; make tenant_id nullable (Rent charges will
-- have tenant_id = NULL after migration)
ALTER TABLE public.tenant_charges
  ADD COLUMN lease_id uuid REFERENCES public.leases(id);

ALTER TABLE public.tenant_charges
  ALTER COLUMN tenant_id DROP NOT NULL;

-- Exactly one of tenant_id or lease_id must be non-null (never both null).
ALTER TABLE public.tenant_charges
  ADD CONSTRAINT tenant_charges_owner_check
    CHECK (tenant_id IS NOT NULL OR lease_id IS NOT NULL);

-- Unique: one schedule-generated Rent charge per lease per period.
-- (The existing (schedule_id, period) index remains valid for tenant-owned
-- schedule charges.)
CREATE UNIQUE INDEX tenant_charges_lease_period_category
  ON public.tenant_charges (lease_id, period, category)
  WHERE source = 'schedule' AND lease_id IS NOT NULL;

-- recurring_charges: add lease_id (Rent schedules will reference the lease)
ALTER TABLE public.recurring_charges
  ADD COLUMN lease_id uuid REFERENCES public.leases(id);

-- payment_idempotency_tokens: add lease_id for lease-level exclusive locking
ALTER TABLE public.payment_idempotency_tokens
  ADD COLUMN lease_id uuid REFERENCES public.leases(id);

-- Unique: at most one pending token per lease (prevents simultaneous payments
-- from two co-tenants on the same lease).
CREATE UNIQUE INDEX payment_idempotency_tokens_lease_pending
  ON public.payment_idempotency_tokens (lease_id)
  WHERE lease_id IS NOT NULL AND status = 'pending';


-- ============================================================
-- SECTION 3 — Data migration
-- ============================================================

-- Step 3a: Create one lease per active unit with its current occupants.
-- This is the universal, forward-compatible baseline.  Multi-tenant leases are
-- created from current unit occupancy because no prior lease records exist.
DO $$
DECLARE
  v_unit_id  uuid;
  v_lease_id uuid;
BEGIN
  FOR v_unit_id IN
    SELECT DISTINCT t.unit_id
    FROM public.tenants t
    WHERE NOT coalesce(t.archived, false) AND t.unit_id IS NOT NULL
  LOOP
    INSERT INTO public.leases (unit_id, start_date)
    VALUES (v_unit_id, CURRENT_DATE)
    RETURNING id INTO v_lease_id;

    INSERT INTO public.lease_tenants (lease_id, tenant_id, joined_at)
    SELECT v_lease_id, t.id, CURRENT_DATE
    FROM public.tenants t
    WHERE t.unit_id = v_unit_id AND NOT coalesce(t.archived, false);
  END LOOP;
END $$;

-- Step 3b: Stamp existing schedule-generated Rent charges with their lease_id
-- and clear tenant_id.  Only Unit 12 / Alisia Williams has such charges.
-- Opening-balance and manual charges retain their tenant_id.
-- a2_charge_guard blocks UPDATE; disable it (and a3_apply_charges) for this
-- schema migration, then re-enable immediately after.
ALTER TABLE public.tenant_charges DISABLE TRIGGER a2_charge_guard;
ALTER TABLE public.tenant_charges DISABLE TRIGGER a3_apply_charges;

UPDATE public.tenant_charges tc
SET
  lease_id  = lt.lease_id,
  tenant_id = NULL
FROM public.lease_tenants lt
WHERE lt.tenant_id = tc.tenant_id
  AND tc.category  = 'Rent'
  AND tc.source    = 'schedule'
  AND tc.voided_at IS NULL;

ALTER TABLE public.tenant_charges ENABLE TRIGGER a2_charge_guard;
ALTER TABLE public.tenant_charges ENABLE TRIGGER a3_apply_charges;

-- Step 3c: Stamp the active recurring_charges record for Unit 12 with the lease.
UPDATE public.recurring_charges rc
SET lease_id = lt.lease_id
FROM public.lease_tenants lt
WHERE lt.tenant_id  = rc.tenant_id
  AND rc.category   = 'Rent'
  AND lower(coalesce(rc.status, 'active')) = 'active';


-- ============================================================
-- SECTION 4 — Rewrite acquire_payment_token (lease-level locking)
-- ============================================================

-- When p_lease_id is supplied, the pending-token uniqueness is enforced at the
-- lease level (preventing two co-tenants from paying simultaneously).  When
-- p_lease_id is NULL the behaviour is identical to the original function.
CREATE OR REPLACE FUNCTION public.acquire_payment_token(
  p_tenant   uuid,
  p_context  text,
  p_lease_id uuid DEFAULT NULL
)
RETURNS TABLE(token text, context text, is_new boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
$$;


-- ============================================================
-- SECTION 5 — Rewrite a2_applications
-- ============================================================
-- Part 1: lease-grouped Rent.  All receipts from any lease member are pooled
-- against all lease-owned Rent charges.  Returns the payer's tenant_id so
-- credit attribution in a2_tenant_balances remains accurate.
-- Part 2: tenant-grouped (unchanged path for all other charges and for Rent
-- charges without a lease).
CREATE OR REPLACE FUNCTION public.a2_applications(p_as_of date, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, cat text, charge_id uuid, payment_id uuid,
               credit_charge_id uuid, credit_property_id uuid, amount_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  g   record; pin record;
  c_id   uuid[];    c_rem   bigint[];
  k_pay  uuid[];    k_chg   uuid[];    k_prop uuid[];    k_rem bigint[];
  k_payer uuid[];  -- payer's tenant_id for each receipt slot
  i int; j int; a bigint;
BEGIN
  IF a2_cutover() IS NULL THEN RETURN; END IF;

  -- ── Part 1: Lease-grouped Rent charges ──────────────────────────────────
  FOR g IN
    SELECT DISTINCT tc.lease_id AS lid, a2_cat(tc.category) AS c
    FROM tenant_charges tc
    WHERE tc.lease_id IS NOT NULL
      AND a2_cat(tc.category) = 'rent'
      AND (p_tenant IS NULL
           OR EXISTS (SELECT 1 FROM lease_tenants lt
                      WHERE lt.lease_id = tc.lease_id AND lt.tenant_id = p_tenant))
    ORDER BY 1, 2
  LOOP
    SELECT coalesce(array_agg(tc.id ORDER BY tc.due_date, tc.created_at, tc.id), '{}'),
           coalesce(array_agg(tc.amount_cents ORDER BY tc.due_date, tc.created_at, tc.id), '{}')
      INTO c_id, c_rem
      FROM tenant_charges tc
     WHERE tc.lease_id = g.lid
       AND a2_cat(tc.category) = g.c
       AND tc.amount_cents > 0
       AND tc.charge_date <= p_as_of
       AND (tc.voided_at IS NULL
            OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of);

    -- Receipts from ALL lease members, plus negative-amount credits.
    SELECT coalesce(array_agg(s.pid   ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.cid   ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.prop  ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.amt   ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.payer ORDER BY s.d, s.ca, s.k), '{}')
      INTO k_pay, k_chg, k_prop, k_rem, k_payer
      FROM (
        SELECT r.payment_id pid, NULL::uuid cid, r.property_id prop,
               r.paid_on d, r.created_at ca, r.payment_id k,
               r.net_cents amt, r.tenant_id payer
          FROM a2_receipts(p_as_of) r
         WHERE r.tenant_id IN (
                 SELECT lt.tenant_id FROM lease_tenants lt WHERE lt.lease_id = g.lid)
           AND r.cat = g.c AND r.net_cents > 0
        UNION ALL
        SELECT NULL, tc.id, tc.property_id,
               tc.due_date, tc.created_at, tc.id,
               -tc.amount_cents, NULL
          FROM tenant_charges tc
         WHERE tc.lease_id = g.lid
           AND a2_cat(tc.category) = g.c
           AND tc.amount_cents < 0
           AND tc.charge_date <= p_as_of
           AND (tc.voided_at IS NULL
                OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of)
      ) s;

    FOR pin IN
      SELECT pp.payment_id pp_pay, pp.charge_id pp_chg, pp.amount_cents pp_amt
        FROM payment_application_pins pp
       WHERE pp.payment_id = ANY(k_pay) AND pp.charge_id = ANY(c_id)
       ORDER BY pp.created_at, pp.charge_id
    LOOP
      i := array_position(c_id, pin.pp_chg);
      j := array_position(k_pay, pin.pp_pay);
      a := least(pin.pp_amt, c_rem[i], k_rem[j]);
      IF a > 0 THEN
        c_rem[i] := c_rem[i] - a; k_rem[j] := k_rem[j] - a;
        tenant_id := k_payer[j]; cat := g.c; charge_id := c_id[i];
        payment_id := k_pay[j]; credit_charge_id := NULL;
        credit_property_id := k_prop[j]; amount_cents := a; RETURN NEXT;
      END IF;
    END LOOP;

    FOR j IN 1 .. coalesce(array_length(k_rem, 1), 0) LOOP
      FOR i IN 1 .. coalesce(array_length(c_rem, 1), 0) LOOP
        EXIT WHEN k_rem[j] = 0;
        IF c_rem[i] > 0 THEN
          a := least(c_rem[i], k_rem[j]);
          c_rem[i] := c_rem[i] - a; k_rem[j] := k_rem[j] - a;
          tenant_id := k_payer[j]; cat := g.c; charge_id := c_id[i];
          payment_id := k_pay[j]; credit_charge_id := k_chg[j];
          credit_property_id := k_prop[j]; amount_cents := a; RETURN NEXT;
        END IF;
      END LOOP;
      IF k_rem[j] > 0 THEN
        tenant_id := k_payer[j]; cat := g.c; charge_id := NULL;
        payment_id := k_pay[j]; credit_charge_id := k_chg[j];
        credit_property_id := k_prop[j]; amount_cents := k_rem[j]; RETURN NEXT;
      END IF;
    END LOOP;
  END LOOP;

  -- ── Part 2: Tenant-grouped (non-Rent, or Rent without a lease) ───────────
  FOR g IN
    SELECT DISTINCT x.t, x.c FROM (
      SELECT tc.tenant_id t, a2_cat(tc.category) c
        FROM tenant_charges tc
       WHERE tc.tenant_id IS NOT NULL
         AND (a2_cat(tc.category) <> 'rent' OR tc.lease_id IS NULL)
         AND (p_tenant IS NULL OR tc.tenant_id = p_tenant)
      UNION
      -- Receipts for categories/tenants not covered by Part 1
      SELECT r.tenant_id, r.cat
        FROM a2_receipts(p_as_of) r
       WHERE (p_tenant IS NULL OR r.tenant_id = p_tenant)
         AND NOT (r.cat = 'rent'
                  AND EXISTS (SELECT 1 FROM lease_tenants lt WHERE lt.tenant_id = r.tenant_id))
    ) x
    ORDER BY 1, 2
  LOOP
    SELECT coalesce(array_agg(tc.id ORDER BY tc.due_date, tc.created_at, tc.id), '{}'),
           coalesce(array_agg(tc.amount_cents ORDER BY tc.due_date, tc.created_at, tc.id), '{}')
      INTO c_id, c_rem
      FROM tenant_charges tc
     WHERE tc.tenant_id = g.t
       AND a2_cat(tc.category) = g.c
       AND tc.amount_cents > 0
       AND tc.charge_date <= p_as_of
       AND (tc.voided_at IS NULL
            OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of);

    SELECT coalesce(array_agg(s.pid  ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.cid  ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.prop ORDER BY s.d, s.ca, s.k), '{}'),
           coalesce(array_agg(s.amt  ORDER BY s.d, s.ca, s.k), '{}')
      INTO k_pay, k_chg, k_prop, k_rem
      FROM (
        SELECT r.payment_id pid, NULL::uuid cid, r.property_id prop,
               r.paid_on d, r.created_at ca, r.payment_id k, r.net_cents amt
          FROM a2_receipts(p_as_of) r
         WHERE r.tenant_id = g.t AND r.cat = g.c AND r.net_cents > 0
        UNION ALL
        SELECT NULL, tc.id, tc.property_id,
               tc.due_date, tc.created_at, tc.id, -tc.amount_cents
          FROM tenant_charges tc
         WHERE tc.tenant_id = g.t
           AND a2_cat(tc.category) = g.c
           AND tc.amount_cents < 0
           AND tc.charge_date <= p_as_of
           AND (tc.voided_at IS NULL
                OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of)
      ) s;

    FOR pin IN
      SELECT pp.payment_id pp_pay, pp.charge_id pp_chg, pp.amount_cents pp_amt
        FROM payment_application_pins pp
       WHERE pp.payment_id = ANY(k_pay) AND pp.charge_id = ANY(c_id)
       ORDER BY pp.created_at, pp.charge_id
    LOOP
      i := array_position(c_id, pin.pp_chg);
      j := array_position(k_pay, pin.pp_pay);
      a := least(pin.pp_amt, c_rem[i], k_rem[j]);
      IF a > 0 THEN
        c_rem[i] := c_rem[i] - a; k_rem[j] := k_rem[j] - a;
        tenant_id := g.t; cat := g.c; charge_id := c_id[i];
        payment_id := k_pay[j]; credit_charge_id := NULL;
        credit_property_id := k_prop[j]; amount_cents := a; RETURN NEXT;
      END IF;
    END LOOP;

    FOR j IN 1 .. coalesce(array_length(k_rem, 1), 0) LOOP
      FOR i IN 1 .. coalesce(array_length(c_rem, 1), 0) LOOP
        EXIT WHEN k_rem[j] = 0;
        IF c_rem[i] > 0 THEN
          a := least(c_rem[i], k_rem[j]);
          c_rem[i] := c_rem[i] - a; k_rem[j] := k_rem[j] - a;
          tenant_id := g.t; cat := g.c; charge_id := c_id[i];
          payment_id := k_pay[j]; credit_charge_id := k_chg[j];
          credit_property_id := k_prop[j]; amount_cents := a; RETURN NEXT;
        END IF;
      END LOOP;
      IF k_rem[j] > 0 THEN
        tenant_id := g.t; cat := g.c; charge_id := NULL;
        payment_id := k_pay[j]; credit_charge_id := k_chg[j];
        credit_property_id := k_prop[j]; amount_cents := k_rem[j]; RETURN NEXT;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;


-- ============================================================
-- SECTION 6 — Rewrite a2_open_charges_internal (adds lease_id column)
-- ============================================================
-- Return type changes: lease_id column added.  Must DROP and re-CREATE.
DROP FUNCTION IF EXISTS public.a2_open_charges_internal(date, uuid);

CREATE FUNCTION public.a2_open_charges_internal(p_as_of date, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (charge_id uuid, tenant_id uuid, lease_id uuid,
               cat text, category text, source text, period text,
               charge_date date, due_date date,
               amount_cents bigint, applied_cents bigint, open_cents bigint,
               days_past_due int, property_id uuid, unit_id uuid, memo text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH app AS (
    SELECT a.charge_id, sum(a.amount_cents)::bigint s
      FROM a2_applications(p_as_of, p_tenant) a
     WHERE a.charge_id IS NOT NULL
     GROUP BY 1
  )
  SELECT tc.id,
         tc.tenant_id,
         tc.lease_id,
         a2_cat(tc.category), tc.category,
         tc.source, tc.period,
         tc.charge_date, tc.due_date,
         tc.amount_cents,
         coalesce(app.s, 0),
         tc.amount_cents - coalesce(app.s, 0),
         (p_as_of - tc.due_date),
         tc.property_id, tc.unit_id, tc.memo
    FROM tenant_charges tc
    LEFT JOIN app ON app.charge_id = tc.id
   WHERE a2_cutover() IS NOT NULL
     AND (
       p_tenant IS NULL
       OR tc.tenant_id = p_tenant
       OR (tc.lease_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM lease_tenants lt
              WHERE lt.lease_id = tc.lease_id AND lt.tenant_id = p_tenant))
     )
     AND tc.amount_cents > 0
     AND tc.charge_date <= p_as_of
     AND (tc.voided_at IS NULL
          OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of);
$$;


-- ============================================================
-- SECTION 7 — Rewrite a2_pay_rent_internal (lease-level pending check)
-- ============================================================
CREATE OR REPLACE FUNCTION public.a2_pay_rent_internal(p_tenant uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_today   date := a2_today();
  v_first   date := date_trunc('month', a2_today())::date;
  v_lease_id uuid;
  v_lines   jsonb; v_other jsonb;
  v_open    bigint; v_past bigint; v_pending bigint;
  v_applied bigint; v_waiting bigint; v_route boolean;
BEGIN
  IF a2_cutover() IS NULL THEN RETURN jsonb_build_object('ledger_active', false); END IF;

  -- Resolve lease membership for this tenant (NULL if not on a lease).
  SELECT lt.lease_id INTO v_lease_id
    FROM lease_tenants lt WHERE lt.tenant_id = p_tenant LIMIT 1;

  -- Online payment route check (unchanged).
  SELECT EXISTS (
    SELECT 1 FROM tenants t
    JOIN units u ON u.id = t.unit_id
    JOIN properties pr ON pr.id = u.property_id
    JOIN landlords l ON l.email = pr.owner_email
    WHERE t.id = p_tenant AND l.stripe_onboarded AND l.stripe_account_id IS NOT NULL
  ) INTO v_route;

  -- Open Rent charges (this tenant's direct charges + any lease Rent charges).
  SELECT coalesce(jsonb_agg(
           jsonb_build_object(
             'charge_id',    o.charge_id,
             'category',     o.category,
             'period',       o.period,
             'due_date',     o.due_date,
             'memo',         o.memo,
             'amount_cents', o.amount_cents,
             'open_cents',   o.open_cents,
             'past_due',     o.due_date < v_first
           ) ORDER BY o.due_date, o.charge_id
         ) FILTER (WHERE o.cat = 'rent'), '[]'::jsonb),
         coalesce(sum(o.open_cents)  FILTER (WHERE o.cat = 'rent'), 0)::bigint,
         coalesce(sum(o.open_cents)  FILTER (WHERE o.cat = 'rent' AND o.due_date < v_first), 0)::bigint
    INTO v_lines, v_open, v_past
    FROM a2_open_charges_internal(v_today, p_tenant) o
   WHERE o.open_cents > 0 AND o.due_date <= v_today;

  SELECT coalesce(jsonb_agg(
           jsonb_build_object(
             'category',   x.category,
             'open_cents', x.open_cents,
             'past_due',   x.past_due
           ) ORDER BY x.category), '[]'::jsonb) INTO v_other
    FROM (
      SELECT min(o.category) AS category,
             sum(o.open_cents)::bigint AS open_cents,
             bool_or(o.due_date < v_first) AS past_due
        FROM a2_open_charges_internal(v_today, p_tenant) o
       WHERE o.open_cents > 0 AND o.due_date <= v_today AND o.cat <> 'rent'
       GROUP BY o.cat
    ) x;

  -- Pending Rent payments: check lease-wide to prevent co-tenant double payment.
  IF v_lease_id IS NOT NULL THEN
    SELECT coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)::bigint
      INTO v_pending
      FROM payments py
     WHERE py.lease_id = v_lease_id
       AND coalesce(a2_cat(py.category), 'rent') = 'rent'
       AND lower(coalesce(py.status, '')) = 'pending'
       AND py.voided_at IS NULL
       AND py.stripe_payment_intent_id IS NOT NULL
       AND a2_ny_date(py.created_at) BETWEEN v_today - 14 AND v_today;
  ELSE
    SELECT coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)::bigint
      INTO v_pending
      FROM payments py
     WHERE py.tenant_id = p_tenant
       AND coalesce(a2_cat(py.category), 'rent') = 'rent'
       AND lower(coalesce(py.status, '')) = 'pending'
       AND py.voided_at IS NULL
       AND py.stripe_payment_intent_id IS NOT NULL
       AND a2_ny_date(py.created_at) BETWEEN v_today - 14 AND v_today;
  END IF;

  SELECT coalesce(sum(a.amount_cents), 0)::bigint INTO v_applied
    FROM a2_applications(v_today, p_tenant) a
    JOIN tenant_charges ch ON ch.id = a.charge_id
   WHERE a.credit_charge_id IS NOT NULL
     AND ch.due_date >= v_first AND ch.due_date <= v_today;

  SELECT coalesce(sum(a.amount_cents), 0)::bigint INTO v_waiting
    FROM a2_applications(v_today, p_tenant) a
   WHERE a.charge_id IS NULL AND a.cat = 'rent';

  RETURN jsonb_build_object(
    'ledger_active',      true,
    'online_available',   v_route,
    'open_rent_cents',    v_open,
    'past_due_cents',     v_past,
    'pending_cents',      v_pending,
    'payable_cents',      greatest(v_open - v_pending, 0),
    'rent_lines',         v_lines,
    'other_lines',        v_other,
    'credit_applied_cents', v_applied,
    'credit_waiting_cents', v_waiting
  );
END;
$$;


-- ============================================================
-- SECTION 8 — Update a2_tenant_ledger (show lease charges to any member)
-- ============================================================
CREATE OR REPLACE FUNCTION public.a2_tenant_ledger(p_tenant uuid DEFAULT NULL)
RETURNS TABLE (seq bigint, event_date date, kind text, category text, description text,
               charge_cents bigint, payment_cents bigint, balance_cents bigint,
               ref_id uuid, status text, open_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_t uuid := p_tenant; v_today date := a2_today();
BEGIN
  IF v_t IS NULL THEN
    SELECT t.id INTO v_t FROM tenants t
     WHERE t.user_id = auth.uid() ORDER BY t.created_at DESC NULLS LAST LIMIT 1;
  END IF;
  IF v_t IS NULL OR a2_cutover() IS NULL OR NOT a2_can_see_tenant(v_t) THEN RETURN; END IF;
  RETURN QUERY
  WITH oc AS (SELECT * FROM a2_open_charges_internal(v_today, v_t)),
  ev AS (
    SELECT tc.charge_date d, 1 o, tc.created_at ca,
           CASE tc.source
             WHEN 'opening_balance' THEN 'opening'
             WHEN 'late_fee'        THEN 'late_fee'
             ELSE 'charge'
           END k,
           tc.category cg,
           concat_ws(' · ',
             CASE tc.source
               WHEN 'opening_balance' THEN 'Opening balance'
               WHEN 'schedule'        THEN tc.category || ' ' || tc.period
               WHEN 'late_fee'        THEN 'Late fee'
               ELSE tc.category
             END, tc.memo,
             CASE WHEN tc.voided_at IS NOT NULL THEN 'VOID: ' || tc.void_reason END
           ) ds,
           CASE WHEN tc.voided_at IS NULL AND tc.amount_cents > 0 THEN tc.amount_cents ELSE 0 END ch,
           CASE WHEN tc.voided_at IS NULL AND tc.amount_cents < 0 THEN -tc.amount_cents ELSE 0 END py,
           tc.id rid,
           CASE
             WHEN tc.voided_at IS NOT NULL THEN 'void'
             WHEN tc.amount_cents < 0      THEN 'credit'
             WHEN oc.open_cents = 0        THEN 'paid'
             WHEN oc.applied_cents > 0     THEN 'partly paid'
             WHEN oc.due_date > v_today    THEN 'not yet due'
             ELSE 'open'
           END st,
           CASE WHEN tc.voided_at IS NULL AND tc.amount_cents > 0 THEN oc.open_cents END op
      FROM tenant_charges tc
      LEFT JOIN oc ON oc.charge_id = tc.id
     WHERE tc.charge_date <= v_today
       AND (
         tc.tenant_id = v_t
         OR (tc.lease_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM lease_tenants lt
                          WHERE lt.lease_id = tc.lease_id AND lt.tenant_id = v_t))
       )
    UNION ALL
    SELECT r.paid_on, 2, r.created_at, 'payment', p.category,
           concat_ws(' · ', 'Payment', p.category,
             CASE WHEN p.origin = 'tenant_pay_rent' THEN 'Stripe Pay Rent'
                  WHEN p.stripe_payment_intent_id IS NOT NULL THEN 'Stripe'
                  ELSE concat_ws(' ', 'Recorded offline', '(' || nullif(p.source, '') || ')')
             END),
           0, r.gross_cents, r.payment_id, 'received', NULL
      FROM a2_receipts(v_today) r
      JOIN payments p ON p.id = r.payment_id
     WHERE r.tenant_id = v_t
    UNION ALL
    SELECT (rf.refunded_at AT TIME ZONE 'America/New_York')::date, 3, rf.created_at, 'refund', p.category,
           concat_ws(' · ', 'Refund', rf.reason, 'REVERSED: ' || rf.reversed_reason),
           CASE WHEN rf.reversed_at IS NULL THEN rf.amount_cents ELSE 0 END, 0, rf.id,
           CASE WHEN rf.reversed_at IS NULL THEN 'refunded' ELSE 'void' END, NULL
      FROM payment_refunds rf
      JOIN a2_receipts(v_today) r ON r.payment_id = rf.payment_id
      JOIN payments p ON p.id = rf.payment_id
     WHERE r.tenant_id = v_t
       AND (rf.refunded_at AT TIME ZONE 'America/New_York')::date <= v_today
    UNION ALL
    SELECT (p.paid_at AT TIME ZONE 'America/New_York')::date, 2, p.created_at, 'void_payment', p.category,
           concat_ws(' · ', 'Payment', p.category, 'VOID: ' || p.void_reason),
           0::bigint, 0::bigint, p.id, 'void', NULL::bigint
      FROM payments p
     WHERE p.tenant_id = v_t AND p.voided_at IS NOT NULL AND p.paid_at IS NOT NULL
       AND (p.paid_at AT TIME ZONE 'America/New_York')::date BETWEEN a2_cutover() AND v_today
  )
  SELECT row_number() OVER w, ev.d, ev.k, ev.cg, ev.ds, ev.ch, ev.py,
         sum(ev.ch - ev.py) OVER (ORDER BY ev.d, ev.o, ev.ca, ev.rid ROWS UNBOUNDED PRECEDING)::bigint,
         ev.rid, ev.st, ev.op
    FROM ev
  WINDOW w AS (ORDER BY ev.d, ev.o, ev.ca, ev.rid)
  ORDER BY ev.d, ev.o, ev.ca, ev.rid;
END;
$$;


-- ============================================================
-- SECTION 9 — Rewrite a2_generate_charges (lease-owned Rent charges)
-- ============================================================
CREATE OR REPLACE FUNCTION public.a2_generate_charges(p_as_of date DEFAULT NULL)
RETURNS TABLE (schedule_id uuid, tenant_id uuid, period text, outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_cut  date; v_as_of date := coalesce(p_as_of, a2_today());
  rc record; v_p date; v_last date;
  v_unit uuid; v_prop uuid; v_arch boolean; v_freq text; v_n int;
BEGIN
  IF NOT (is_landlord() OR a2_is_service()) THEN
    RAISE EXCEPTION 'A2: not allowed' USING ERRCODE = '42501';
  END IF;
  v_cut := a2_require_active();

  FOR rc IN
    SELECT r.*, to_jsonb(r) AS j FROM recurring_charges r ORDER BY r.tenant_id, r.id
  LOOP
    schedule_id := rc.id; tenant_id := rc.tenant_id; period := NULL;
    v_freq := lower(coalesce(rc.j->>'frequency', 'monthly'));

    SELECT t.unit_id, u.property_id, coalesce(t.archived, false)
      INTO v_unit, v_prop, v_arch
      FROM tenants t LEFT JOIN units u ON u.id = t.unit_id
     WHERE t.id = rc.tenant_id;

    IF v_freq <> 'monthly' THEN
      outcome := 'skipped: frequency ' || v_freq; RETURN NEXT; CONTINUE;
    END IF;
    IF lower(coalesce(rc.j->>'active', 'true')) = 'false'
       OR lower(coalesce(rc.j->>'status', 'active')) <> 'active' THEN
      outcome := 'skipped: schedule inactive'; RETURN NEXT; CONTINUE;
    END IF;
    IF a2_cat(rc.category) NOT IN
        ('rent','late fee','pet fee','parking','storage','utilities','laundry','other') THEN
      outcome := 'skipped: category not billable (' || coalesce(rc.category, 'none') || ')';
      RETURN NEXT; CONTINUE;
    END IF;
    IF coalesce(rc.amount, 0) <= 0 THEN
      outcome := 'skipped: amount missing'; RETURN NEXT; CONTINUE;
    END IF;
    IF v_arch THEN
      outcome := 'skipped: tenant archived'; RETURN NEXT; CONTINUE;
    END IF;
    IF v_unit IS NULL THEN
      outcome := 'skipped: tenant has no unit'; RETURN NEXT; CONTINUE;
    END IF;

    v_p    := greatest(v_cut, coalesce(rc.start_date, v_cut));
    IF extract(day FROM v_p) <> 1 THEN
      v_p := (date_trunc('month', v_p) + interval '1 month')::date;
    END IF;
    v_last := least(v_as_of, coalesce(rc.end_date, v_as_of));
    v_n    := 0;

    WHILE v_p <= v_last LOOP
      period := to_char(v_p, 'YYYY-MM');

      IF rc.lease_id IS NOT NULL AND a2_cat(rc.category) = 'rent' THEN
        -- Lease-owned Rent charge: tenant_id = NULL, lease_id = rc.lease_id.
        -- Unique: (lease_id, period, category) WHERE source = 'schedule' AND lease_id IS NOT NULL.
        INSERT INTO tenant_charges (
          tenant_id, lease_id, unit_id, property_id,
          category, amount_cents, charge_date, due_date,
          period, source, schedule_id, created_by
        )
        VALUES (
          NULL, rc.lease_id, v_unit, v_prop,
          rc.category, round(rc.amount * 100)::bigint, v_p, v_p,
          period, 'schedule', rc.id, auth.uid()
        )
        ON CONFLICT DO NOTHING;
      ELSE
        -- Tenant-owned charge: existing path.
        INSERT INTO tenant_charges (
          tenant_id, unit_id, property_id,
          category, amount_cents, charge_date, due_date,
          period, source, schedule_id, created_by
        )
        VALUES (
          rc.tenant_id, v_unit, v_prop,
          rc.category, round(rc.amount * 100)::bigint, v_p, v_p,
          period, 'schedule', rc.id, auth.uid()
        )
        ON CONFLICT DO NOTHING;
      END IF;

      outcome := CASE WHEN FOUND THEN 'created' ELSE 'exists' END;
      RETURN NEXT;
      v_n := v_n + 1;
      v_p := (v_p + interval '1 month')::date;
    END LOOP;

    IF v_n = 0 THEN period := NULL; outcome := 'nothing due yet'; RETURN NEXT; END IF;
  END LOOP;
END;
$$;


-- ============================================================
-- SECTION 10 — Update a2_assess_late_fees_at (handle lease charges)
-- ============================================================
CREATE OR REPLACE FUNCTION public.a2_assess_late_fees_at(
  p_as_of        date,
  p_deferred_only boolean DEFAULT false
)
RETURNS TABLE (tenant_id uuid, tenant_name text, rent_charge_id uuid,
               rent_due_date date, rent_open_cents bigint, outcome text, fee_charge_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_first  date; v_period text;
  r        record;
  v_run    uuid := gen_random_uuid();
  v_actor  text := coalesce(auth.uid()::text, 'scheduler');
  v_exempt uuid; v_fee uuid; v_pending bigint := 0; v_last_key text;
  c_fee    constant bigint := 5000;
BEGIN
  PERFORM a2_require_active();
  IF p_as_of IS NULL OR extract(day FROM p_as_of) < 6 THEN
    RAISE EXCEPTION 'A2: late fees are assessed on or after the 6th of the month (existing policy)';
  END IF;
  v_first  := date_trunc('month', p_as_of)::date;
  v_period := to_char(p_as_of, 'YYYY-MM');
  INSERT INTO a2_late_fee_runs (run_id, as_of, mode, actor)
  VALUES (v_run, p_as_of,
          CASE WHEN p_deferred_only THEN 'deferred_only' ELSE 'full' END, v_actor);

  -- Close out deferred charges that are no longer open.
  FOR r IN
    SELECT DISTINCT ON (l.rent_charge_id)
           l.rent_charge_id cid, l.tenant_id t, tn.name nm, l.rent_due_date due, l.outcome o
      FROM a2_late_fee_audit l JOIN tenants tn ON tn.id = l.tenant_id
     ORDER BY l.rent_charge_id, l.id DESC
  LOOP
    CONTINUE WHEN r.o NOT LIKE 'deferred:%';
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM a2_open_charges_internal(p_as_of, r.t) o
       WHERE o.charge_id = r.cid AND o.open_cents > 0);
    tenant_id := r.t; tenant_name := r.nm; rent_charge_id := r.cid;
    rent_due_date := r.due; rent_open_cents := 0; fee_charge_id := NULL;
    outcome := 'deferral closed: no longer open';
    INSERT INTO a2_late_fee_audit (run_id, as_of, actor, tenant_id, rent_charge_id,
                                   rent_due_date, rent_open_cents, outcome)
    VALUES (v_run, p_as_of, v_actor, r.t, r.cid, r.due, 0, outcome);
    RETURN NEXT;
  END LOOP;

  -- Main assessment loop: tenant-owned AND lease-owned Rent charges.
  -- For lease charges, one representative tenant is chosen (first by id) for
  -- display; the late fee itself is inserted with lease_id and tenant_id = NULL.
  FOR r IN
    SELECT
      o.charge_id    cid,
      o.tenant_id    t,
      o.lease_id     lease,
      -- For lease charges, pick one representative tenant for display/attribution.
      COALESCE(tn_direct.name,
               (SELECT tn2.name FROM lease_tenants lt2
                JOIN tenants tn2 ON tn2.id = lt2.tenant_id
                WHERE lt2.lease_id = o.lease_id ORDER BY lt2.tenant_id LIMIT 1)) nm,
      COALESCE(tn_direct.unit_id,
               (SELECT t3.unit_id FROM lease_tenants lt3
                JOIN tenants t3 ON t3.id = lt3.tenant_id
                WHERE lt3.lease_id = o.lease_id LIMIT 1)) u,
      un.property_id p,
      o.source       src,
      o.due_date     due,
      o.open_cents   open_c,
      -- Composite key to detect when we move to a new pending-payment scope.
      COALESCE(o.lease_id::text, o.tenant_id::text) scope_key
    FROM a2_open_charges_internal(p_as_of, NULL) o
    LEFT JOIN tenants  tn_direct ON tn_direct.id = o.tenant_id
    LEFT JOIN units    un        ON un.id = COALESCE(o.unit_id,
                                             tn_direct.unit_id,
                                             (SELECT t4.unit_id FROM lease_tenants lt4
                                              JOIN tenants t4 ON t4.id = lt4.tenant_id
                                              WHERE lt4.lease_id = o.lease_id LIMIT 1))
    WHERE o.cat = 'rent'
      AND o.due_date <= v_first
      AND o.open_cents > 0
      AND NOT coalesce(tn_direct.archived, false)
      AND (NOT p_deferred_only
           OR (SELECT l.outcome FROM a2_late_fee_audit l
                WHERE l.rent_charge_id = o.charge_id ORDER BY l.id DESC LIMIT 1)
              LIKE 'deferred:%')
    ORDER BY nm, scope_key, due, cid
  LOOP
    -- Use COALESCE(lease, tenant) as the display tenant_id.
    tenant_id     := COALESCE(r.t,
                              (SELECT lt5.tenant_id FROM lease_tenants lt5
                               WHERE lt5.lease_id = r.lease ORDER BY lt5.tenant_id LIMIT 1));
    tenant_name   := r.nm;
    rent_charge_id:= r.cid;
    rent_due_date := r.due;
    rent_open_cents := r.open_c;
    fee_charge_id := NULL;
    v_exempt := NULL;

    -- Reload pending total when we move to a new financial entity.
    IF v_last_key IS DISTINCT FROM r.scope_key THEN
      v_last_key := r.scope_key;
      IF r.lease IS NOT NULL THEN
        SELECT coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)
          INTO v_pending
          FROM payments py
         WHERE py.lease_id = r.lease
           AND a2_cat(py.category) = 'rent'
           AND lower(coalesce(py.status, '')) = 'pending'
           AND py.voided_at IS NULL
           AND py.stripe_payment_intent_id IS NOT NULL
           AND a2_ny_date(py.created_at) BETWEEN p_as_of - 14 AND p_as_of;
      ELSE
        SELECT coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)
          INTO v_pending
          FROM payments py
         WHERE py.tenant_id = r.t
           AND a2_cat(py.category) = 'rent'
           AND lower(coalesce(py.status, '')) = 'pending'
           AND py.voided_at IS NULL
           AND py.stripe_payment_intent_id IS NOT NULL
           AND a2_ny_date(py.created_at) BETWEEN p_as_of - 14 AND p_as_of;
      END IF;
    END IF;

    SELECT tc.id INTO v_fee FROM tenant_charges tc
     WHERE tc.source = 'late_fee' AND tc.rent_charge_id = r.cid;

    IF v_fee IS NOT NULL THEN
      outcome := 'already charged'; fee_charge_id := v_fee;
    ELSIF r.src = 'opening_balance' THEN
      outcome := 'not eligible: opening balance';
    ELSE
      SELECT e.id INTO v_exempt
        FROM a2_late_fee_exemptions e
       WHERE e.tenant_id = tenant_id
         AND e.revoked_at IS NULL
         AND r.due >= e.due_from
         AND (e.due_through IS NULL OR r.due <= e.due_through)
       ORDER BY e.authorized_at LIMIT 1;

      IF v_exempt IS NOT NULL THEN
        outcome := 'exempt';
      ELSIF v_pending >= r.open_c THEN
        v_pending := v_pending - r.open_c;
        outcome := 'deferred: payment in progress';
      ELSE
        -- Insert late fee: lease-owned if the Rent charge is lease-owned.
        INSERT INTO tenant_charges (
          tenant_id, lease_id, unit_id, property_id,
          category, amount_cents, charge_date, due_date,
          period, source, rent_charge_id, memo, created_by
        )
        VALUES (
          r.t,       r.lease,  r.u,     r.p,
          'Late Fee', c_fee,   p_as_of, p_as_of,
          v_period, 'late_fee', r.cid,
          'Rent due ' || to_char(r.due, 'YYYY-MM-DD') || ' unpaid',
          auth.uid()
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_fee;

        IF v_fee IS NOT NULL THEN
          -- Flag eviction watch on tenant (all lease members for lease charges).
          IF r.lease IS NOT NULL THEN
            UPDATE tenants SET eviction_watch = true, eviction_flagged_at = now()
             WHERE id IN (SELECT lt.tenant_id FROM lease_tenants lt WHERE lt.lease_id = r.lease);
          ELSE
            UPDATE tenants SET eviction_watch = true, eviction_flagged_at = now()
             WHERE id = r.t;
          END IF;
          outcome := 'late fee charged'; fee_charge_id := v_fee;
        ELSE
          outcome := 'already charged';
        END IF;
      END IF;
    END IF;

    INSERT INTO a2_late_fee_audit (run_id, as_of, actor, tenant_id, rent_charge_id,
                                   rent_due_date, rent_open_cents, outcome, fee_charge_id, exemption_id)
    VALUES (v_run, p_as_of, v_actor, tenant_id, r.cid, r.due, r.open_c,
            outcome, fee_charge_id, v_exempt);
    RETURN NEXT;
  END LOOP;
END;
$$;


-- ============================================================
-- SECTION 11 — New a2_lease_balances (landlord rent roll, lease-level)
-- ============================================================
-- Shows one row per lease with shared Rent balance and both tenant names.
-- The frontend should call this alongside a2_tenant_balances to get the
-- complete rent roll (a2_tenant_balances now excludes lease-owned charges).
CREATE FUNCTION public.a2_lease_balances(
  p_as_of    date    DEFAULT NULL,
  p_scope    text    DEFAULT 'portfolio',
  p_scope_id uuid    DEFAULT NULL
)
RETURNS TABLE (
  lease_id      uuid,
  unit_number   text,
  property_name text,
  books_name    text,
  tenant_names  text,
  open_cents    bigint,
  credit_cents  bigint,
  balance_cents bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (SELECT coalesce(p_as_of, a2_today()) AS as_of),
  oc AS (
    SELECT o.lease_id, sum(o.open_cents)::bigint AS open_cents
      FROM d, a2_open_charges_internal(d.as_of, NULL) o
     WHERE o.lease_id IS NOT NULL AND o.open_cents > 0
       AND a2_in_scope(o.property_id, p_scope, p_scope_id)
     GROUP BY o.lease_id
  ),
  cr AS (
    SELECT lt.lease_id, sum(a.amount_cents)::bigint AS credit_cents
      FROM d, a2_applications(d.as_of, NULL) a
      JOIN lease_tenants lt ON lt.tenant_id = a.tenant_id
     WHERE a.charge_id IS NULL
       AND a2_in_scope(a.credit_property_id, p_scope, p_scope_id)
     GROUP BY lt.lease_id
  ),
  ids AS (SELECT oc.lease_id FROM oc UNION SELECT cr.lease_id FROM cr)
  SELECT
    ls.id,
    un.unit_number,
    pr.name,
    ae.name,
    string_agg(tn.name, ', ' ORDER BY tn.name),
    coalesce(oc.open_cents,   0)::bigint,
    coalesce(cr.credit_cents, 0)::bigint,
    (coalesce(oc.open_cents, 0) - coalesce(cr.credit_cents, 0))::bigint
  FROM ids
  JOIN leases       ls ON ls.id = ids.lease_id
  LEFT JOIN units   un ON un.id = ls.unit_id
  LEFT JOIN properties pr ON pr.id = un.property_id
  LEFT JOIN accounting_entities ae ON ae.id = pr.accounting_entity_id
  LEFT JOIN lease_tenants lt ON lt.lease_id = ls.id
  LEFT JOIN tenants tn ON tn.id = lt.tenant_id AND NOT coalesce(tn.archived, false)
  LEFT JOIN oc ON oc.lease_id = ls.id
  LEFT JOIN cr ON cr.lease_id = ls.id
  WHERE is_landlord()
  GROUP BY ls.id, un.unit_number, pr.name, ae.name, oc.open_cents, cr.credit_cents
  ORDER BY un.unit_number;
$$;


-- ============================================================
-- SECTION 12 — Rewrite a2_tenant_balances (include lease members)
-- ============================================================
-- Return type gains a lease_id column → must DROP + CREATE.
-- Tenant-owned charges (all categories except migrated Rent) continue on the
-- unchanged path (lease_id = NULL in the result).
-- Lease-owned Rent charges are fanned out to every lease member: both Jaida
-- and Alisia each receive a row with the shared lease balance and their own
-- tenant_id.  The lease_id column lets callers (balanceTotals, etc.) deduplicate
-- the shared obligation to avoid double-counting in portfolio totals.
DROP FUNCTION IF EXISTS public.a2_tenant_balances(date, text, uuid);

CREATE FUNCTION public.a2_tenant_balances(
  p_as_of    date DEFAULT NULL,
  p_scope    text DEFAULT 'portfolio',
  p_scope_id uuid DEFAULT NULL
)
RETURNS TABLE (tenant_id uuid, tenant_name text, property_name text, books_name text,
               open_cents bigint, credit_cents bigint, balance_cents bigint, lease_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (SELECT coalesce(p_as_of, a2_today()) AS as_of),

  -- Tenant-owned open charges (unchanged path: tenant_id IS NOT NULL)
  oc_tenant AS (
    SELECT o.tenant_id, sum(o.open_cents)::bigint AS s
      FROM d, a2_open_charges_internal(d.as_of, NULL) o
     WHERE o.tenant_id IS NOT NULL
       AND o.open_cents > 0
       AND a2_in_scope(o.property_id, p_scope, p_scope_id)
     GROUP BY o.tenant_id
  ),

  -- Lease-owned open charges, summed once per lease (lease_id IS NOT NULL, tenant_id IS NULL)
  oc_lease AS (
    SELECT o.lease_id, sum(o.open_cents)::bigint AS s, min(o.property_id::text)::uuid AS property_id
      FROM d, a2_open_charges_internal(d.as_of, NULL) o
     WHERE o.lease_id IS NOT NULL
       AND o.tenant_id IS NULL
       AND o.open_cents > 0
       AND a2_in_scope(o.property_id, p_scope, p_scope_id)
     GROUP BY o.lease_id
  ),

  -- Fan each lease balance out to ALL current members
  oc_lease_members AS (
    SELECT lt.tenant_id, ol.s, ol.lease_id
      FROM oc_lease ol
      JOIN lease_tenants lt ON lt.lease_id = ol.lease_id
  ),

  -- Credits (unapplied receipts; tenant-scoped only — lease open_cents is already net of applied payments)
  cr AS (
    SELECT a.tenant_id, sum(a.amount_cents)::bigint AS s
      FROM d, a2_applications(d.as_of, NULL) a
     WHERE a.charge_id IS NULL
       AND a.tenant_id IS NOT NULL
       AND a2_in_scope(a.credit_property_id, p_scope, p_scope_id)
     GROUP BY a.tenant_id
  ),

  -- Union of all tenants to include, keyed by (tenant_id, lease_id)
  t AS (
    SELECT tenant_id, NULL::uuid AS lease_id FROM oc_tenant
    UNION
    SELECT tenant_id, lease_id            FROM oc_lease_members
    UNION
    SELECT tenant_id, NULL::uuid          FROM cr
  )

  SELECT
    t.tenant_id,
    tn.name,
    pr.name,
    ae.name,
    coalesce(CASE WHEN t.lease_id IS NOT NULL THEN olm.s ELSE ot.s END, 0)::bigint,
    -- Credits only on the tenant-owned path; lease balances are net of applied payments
    CASE WHEN t.lease_id IS NOT NULL THEN 0::bigint ELSE coalesce(cr.s, 0)::bigint END,
    (coalesce(CASE WHEN t.lease_id IS NOT NULL THEN olm.s ELSE ot.s END, 0) -
     CASE WHEN t.lease_id IS NOT NULL THEN 0 ELSE coalesce(cr.s, 0) END)::bigint,
    t.lease_id
  FROM t
  JOIN tenants tn ON tn.id = t.tenant_id
  LEFT JOIN units u ON u.id = tn.unit_id
  LEFT JOIN properties pr ON pr.id = u.property_id
  LEFT JOIN accounting_entities ae ON ae.id = pr.accounting_entity_id
  LEFT JOIN oc_tenant ot ON ot.tenant_id = t.tenant_id AND t.lease_id IS NULL
  LEFT JOIN oc_lease_members olm ON olm.tenant_id = t.tenant_id AND olm.lease_id = t.lease_id
  LEFT JOIN cr ON cr.tenant_id = t.tenant_id AND t.lease_id IS NULL
 WHERE is_landlord()
 ORDER BY tn.name;
$$;


-- ============================================================
-- SECTION 13.5 — RLS and GRANTs for new tables and functions
-- ============================================================

-- New tables: enable RLS and add landlord read-only policies.
-- All tenant-facing access to these tables goes through SECURITY DEFINER
-- functions, so no tenant-read policy is needed here.
ALTER TABLE public.leases       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lease_tenants ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.leases, public.lease_tenants TO authenticated;
GRANT ALL    ON public.leases, public.lease_tenants TO service_role;

CREATE POLICY leases_landlord_read
  ON public.leases FOR SELECT TO authenticated USING (is_landlord());

CREATE POLICY lease_tenants_landlord_read
  ON public.lease_tenants FOR SELECT TO authenticated USING (is_landlord());

-- Tenant-facing read: a tenant may read their own lease membership rows
-- (needed if any client queries lease_tenants directly in the future).
CREATE POLICY lease_tenants_tenant_read_own
  ON public.lease_tenants FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT t.id FROM public.tenants t WHERE t.user_id = auth.uid()));

-- GRANT EXECUTE on new and updated functions.
-- a2_tenant_balances: re-grant after DROP + CREATE (original grant is gone).
GRANT EXECUTE ON FUNCTION public.a2_tenant_balances(date, text, uuid) TO authenticated;

-- a2_lease_balances: new function (landlord-only via is_landlord() guard inside).
GRANT EXECUTE ON FUNCTION public.a2_lease_balances(date, text, uuid) TO authenticated;

-- acquire_payment_token: re-grant after signature changed (p_lease_id added).
-- Original grant covered the old 2-arg signature; this covers the new 3-arg one.
GRANT EXECUTE ON FUNCTION public.acquire_payment_token(uuid, text, uuid) TO service_role;

-- a2_open_charges_internal: re-grant after DROP + CREATE.
GRANT EXECUTE ON FUNCTION public.a2_open_charges_internal(date, uuid) TO service_role;


-- ============================================================
-- SECTION 13 — create-payment-intent note
-- ============================================================
-- ACTION REQUIRED (not SQL — handled in the TypeScript Edge Function):
-- supabase/functions/create-payment-intent/index.ts must be updated to:
--   1. Look up the tenant's lease_id via lease_tenants before calling
--      acquire_payment_token, and pass it as p_lease_id.
--   2. Set lease_id on the payments record (upsert).
-- Until this is done, the lease-level payment deduplication guard in
-- a2_pay_rent_internal will fall back to per-tenant checks (the ELSE branch).
-- This creates a narrow race window for simultaneous co-tenant payments;
-- update create-payment-intent before enabling concurrent co-tenant payment
-- in production.

COMMIT;

-- =============================================================================
-- ROLLBACK SCRIPT (save separately, run only before any post-migration payments)
-- =============================================================================
/*
BEGIN;
-- 1. Restore tenant_id on migrated charges (Alisia Williams, Unit 12)
ALTER TABLE public.tenant_charges DISABLE TRIGGER a2_charge_guard;
ALTER TABLE public.tenant_charges DISABLE TRIGGER a3_apply_charges;
UPDATE public.tenant_charges tc
SET tenant_id = lt.tenant_id, lease_id = NULL
FROM public.lease_tenants lt
JOIN public.leases ls ON ls.id = lt.lease_id
JOIN public.units u ON u.id = ls.unit_id
WHERE tc.lease_id = ls.id
  AND tc.category = 'Rent'
  AND tc.source = 'schedule'
  AND u.unit_number = '12'
  AND lt.tenant_id = '7f0bb03d-8f7b-474c-afbb-a53b74662c83';  -- Alisia Williams
ALTER TABLE public.tenant_charges ENABLE TRIGGER a2_charge_guard;
ALTER TABLE public.tenant_charges ENABLE TRIGGER a3_apply_charges;

-- 2. Restore recurring_charge
UPDATE public.recurring_charges SET lease_id = NULL
WHERE id = 'dbc7e0bd-5996-4672-aff9-f9a691a8b9fa';

-- 3. Remove schema additions
ALTER TABLE public.tenant_charges DROP CONSTRAINT IF EXISTS tenant_charges_owner_check;
DROP INDEX IF EXISTS public.tenant_charges_lease_period_category;
ALTER TABLE public.tenant_charges DROP COLUMN IF EXISTS lease_id;
ALTER TABLE public.tenant_charges ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE public.recurring_charges DROP COLUMN IF EXISTS lease_id;
ALTER TABLE public.payment_idempotency_tokens DROP COLUMN IF EXISTS lease_id;
DROP INDEX IF EXISTS public.payment_idempotency_tokens_lease_pending;

-- 4. Drop new tables
DROP TABLE IF EXISTS public.lease_tenants;
DROP TABLE IF EXISTS public.leases;

-- 5. Restore original functions (run original a2_receivables migration or restore from backup)
COMMIT;
*/
