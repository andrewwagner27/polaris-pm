-- Fix: a2_pay_rent_internal pending payment 14-day window
--
-- Root cause: a2_pay_rent_internal previously ignored pending payments older
-- than 14 days when computing payable_cents. After 14 days, a stuck-pending
-- payment stopped blocking new charges, risking duplicate charges for the
-- same period. The 14-day cutoff was intended as a safety valve for payments
-- that never completed, but it silently removed protection rather than
-- surfacing the stale payment for review.
--
-- Fix:
--   1. Remove the BETWEEN v_today-14 AND v_today constraint. All pending
--      payments now block new charges regardless of age until they reach a
--      terminal state (paid / failed).
--   2. Add stale_pending_cents to the return object: the total of pending
--      payments older than 14 days. The UI can surface a warning so ops /
--      the tenant know an old payment needs review, without silently expiring
--      the protection.
--
-- Rollback: apply 20261204000000_fix_14day_pending_window_rollback.sql

CREATE OR REPLACE FUNCTION public.a2_pay_rent_internal(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today   date := a2_today();
  v_first   date := date_trunc('month', a2_today())::date;
  v_lease_id uuid;
  v_lines   jsonb; v_other jsonb;
  v_open    bigint; v_past bigint; v_pending bigint; v_pending_stale bigint;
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
  -- No age limit: a pending payment blocks charges until it reaches a terminal
  -- state. stale_pending_cents flags the amount of payments older than 14 days
  -- so the UI can surface a warning without silently removing protection.
  IF v_lease_id IS NOT NULL THEN
    SELECT
      coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)::bigint,
      coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint))
        FILTER (WHERE a2_ny_date(py.created_at) < v_today - 14), 0)::bigint
      INTO v_pending, v_pending_stale
      FROM payments py
     WHERE py.lease_id = v_lease_id
       AND coalesce(a2_cat(py.category), 'rent') = 'rent'
       AND lower(coalesce(py.status, '')) = 'pending'
       AND py.voided_at IS NULL
       AND py.stripe_payment_intent_id IS NOT NULL;
  ELSE
    SELECT
      coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)), 0)::bigint,
      coalesce(sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint))
        FILTER (WHERE a2_ny_date(py.created_at) < v_today - 14), 0)::bigint
      INTO v_pending, v_pending_stale
      FROM payments py
     WHERE py.tenant_id = p_tenant
       AND coalesce(a2_cat(py.category), 'rent') = 'rent'
       AND lower(coalesce(py.status, '')) = 'pending'
       AND py.voided_at IS NULL
       AND py.stripe_payment_intent_id IS NOT NULL;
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
    'ledger_active',          true,
    'online_available',       v_route,
    'open_rent_cents',        v_open,
    'past_due_cents',         v_past,
    'pending_cents',          v_pending,
    'stale_pending_cents',    v_pending_stale,
    'payable_cents',          greatest(v_open - v_pending, 0),
    'rent_lines',             v_lines,
    'other_lines',            v_other,
    'credit_applied_cents',   v_applied,
    'credit_waiting_cents',   v_waiting
  );
END;
$function$;
