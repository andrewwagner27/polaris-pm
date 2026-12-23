-- Rollback of STAGED_20261226000000_rent_reliability.sql. Put the previous website and payment functions back first.
-- Restores the exact earlier late-fee, Pay Rent and Collections functions and removes the new rules.
-- The two record tables (rent_reminder_log, job_runs) are kept: they are only records, and nothing older reads them.
begin;
set local lock_timeout = '5s';
drop trigger if exists aa_payments_keep_history on public.payments;
drop function if exists public.payments_keep_history();
CREATE OR REPLACE FUNCTION public.a2_assess_late_fees_at(p_as_of date, p_deferred_only boolean DEFAULT false)
 RETURNS TABLE(tenant_id uuid, tenant_name text, rent_charge_id uuid, rent_due_date date, rent_open_cents bigint, outcome text, fee_charge_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
       WHERE (e.tenant_id = r.t OR (r.lease IS NOT NULL AND EXISTS (
                 SELECT 1 FROM lease_tenants lx WHERE lx.lease_id = r.lease AND lx.tenant_id = e.tenant_id)))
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
$function$

;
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
  v_others jsonb; v_others_open bigint; v_pending_other bigint; v_rent_left bigint;
BEGIN
  IF a2_cutover() IS NULL THEN RETURN jsonb_build_object('ledger_active', false); END IF;

  -- Resolve lease membership for this tenant (NULL if not on a lease).
  v_lease_id := lease_current_for_tenant(p_tenant);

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
    FROM a2_open_charges_internal(v_today + 10, p_tenant) o
   WHERE o.open_cents > 0 AND o.due_date <= v_today + 10;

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
    FROM a2_applications(v_today + 10, p_tenant) a
   WHERE a.charge_id IS NULL AND a.cat = 'rent';

-- Other charges due today (late fee, a one-off parking or pet charge), less what a payment still clearing already
  -- covers. Deposits and last month's rent are held money, not income, so they are never part of a Pay Rent payment.
  SELECT coalesce(sum(pp.amount_cents), 0)::bigint INTO v_pending_other
    FROM payment_application_pins pp JOIN payments py ON py.id = pp.payment_id
   WHERE (py.tenant_id = p_tenant OR py.lease_id = v_lease_id)
     AND lower(coalesce(py.status, '')) = 'pending' AND py.voided_at IS NULL AND py.stripe_payment_intent_id IS NOT NULL;
  SELECT coalesce(jsonb_agg(jsonb_build_object('charge_id', y.charge_id, 'category', y.category, 'due_date', y.due_date, 'memo', y.memo,
                                               'open_cents', y.left_cents, 'past_due', y.due_date < v_first)
                            ORDER BY y.due_date, y.charge_id), '[]'::jsonb),
         coalesce(sum(y.left_cents), 0)::bigint
    INTO v_others, v_others_open
    FROM (
      SELECT o.charge_id, o.category, o.due_date, o.memo,
             o.open_cents - coalesce((SELECT sum(pp.amount_cents) FROM payment_application_pins pp JOIN payments py ON py.id = pp.payment_id
                                       WHERE pp.charge_id = o.charge_id AND lower(coalesce(py.status, '')) = 'pending'
                                         AND py.voided_at IS NULL AND py.stripe_payment_intent_id IS NOT NULL), 0)::bigint AS left_cents
        FROM a2_open_charges_internal(v_today, p_tenant) o
       WHERE o.open_cents > 0 AND o.due_date <= v_today AND o.cat <> 'rent'
         AND coalesce((a1_payment_account(o.category)).code, '') NOT IN ('2100', '2150')
         AND coalesce((a1_payment_account(o.category)).err, '') <> 'non_operating_category'
    ) y WHERE y.left_cents > 0;
  v_rent_left := greatest(v_open - (v_pending - v_pending_other), 0);

  RETURN jsonb_build_object(
    'ledger_active',          true,
    'other_charges',          v_others,
    'other_payable_cents',    v_others_open,
    'pending_other_cents',    v_pending_other,
    'total_payable_cents',    v_rent_left + v_others_open,
    'online_available',       v_route,
    'open_rent_cents',        v_open,
    'past_due_cents',         v_past,
    'pending_cents',          v_pending,
    'stale_pending_cents',    v_pending_stale,
    'payable_cents',          v_rent_left,
    'rent_lines',             v_lines,
    'other_lines',            v_other,
    'credit_applied_cents',   v_applied,
    'credit_waiting_cents',   v_waiting
  );
END;
$function$

;
CREATE OR REPLACE FUNCTION public.a3_collections(p_as_of date DEFAULT NULL::date, p_scope text DEFAULT 'portfolio'::text, p_scope_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(tenant_id uuid, tenant_name text, email text, phone text, property_name text, unit_number text, books_name text, owner_name text, current_cents bigint, d30_cents bigint, d60_cents bigint, d90_cents bigint, open_cents bigint, credit_cents bigint, balance_cents bigint, overdue_cents bigint, overdue_charges integer, oldest_due date, days_past_due integer, late_fee_open_cents bigint, last_payment_on date, last_payment_cents bigint, payment_status text, eviction_watch boolean, cash_overpayment_cents bigint, rental_credit_cents bigint, opening_credit_cents bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH d AS (SELECT coalesce(p_as_of, a2_today()) AS as_of),
  a AS (SELECT g.* FROM d, a2_aging(d.as_of, p_scope, p_scope_id) g WHERE g.open_cents > 0),
  oc AS (SELECT o.* FROM d, a2_open_charges_internal(d.as_of, NULL) o
         WHERE o.open_cents > 0 AND a2_in_scope(o.property_id, p_scope, p_scope_id)),
  rc AS (SELECT r.* FROM d, a3_receipts(d.as_of, NULL) r)
  SELECT a.tenant_id, a.tenant_name, tn.email::text, to_jsonb(tn) ->> 'phone', a.property_name, u.unit_number::text, a.books_name, oe.name,
         a.current_cents, a.d30_cents, a.d60_cents, a.d90_cents, a.open_cents, a.credit_cents, a.balance_cents,
         coalesce(st.overdue, 0)::bigint, coalesce(st.n, 0)::int, st.oldest, coalesce(d.as_of - st.oldest, 0),
         coalesce(st.fees, 0)::bigint, lp.paid_on, lp.cents,
         CASE WHEN py.settling THEN 'settling'
              WHEN py.returned THEN 'returned'
              WHEN py.failed THEN 'failed'
              WHEN coalesce(st.n, 0) = 0 THEN 'not_yet_due'
              WHEN st.partial THEN 'partial'
              ELSE 'no_payment' END,
         EXISTS (SELECT 1 FROM tenant_private tp WHERE tp.tenant_id = tn.id AND tp.eviction_watch),
         coalesce(cb.cash_overpayment_cents, 0), coalesce(cb.rental_credit_cents, 0), coalesce(cb.opening_credit_cents, 0)
  FROM a CROSS JOIN d
  JOIN tenants tn ON tn.id = a.tenant_id
  LEFT JOIN units u ON u.id = tn.unit_id
  LEFT JOIN properties pr ON pr.id = u.property_id
  LEFT JOIN accounting_entities ae ON ae.id = pr.accounting_entity_id
  LEFT JOIN ownership_entities oe ON oe.id = ae.owner_entity_id
  LEFT JOIN LATERAL (SELECT sum(oc.open_cents) FILTER (WHERE oc.due_date < d.as_of) overdue, count(*) FILTER (WHERE oc.due_date < d.as_of) n,
                            min(oc.due_date) FILTER (WHERE oc.due_date < d.as_of) oldest,
                            sum(oc.open_cents) FILTER (WHERE oc.cat = 'late fee') fees,
                            bool_or(oc.applied_cents > 0) partial
                     FROM oc WHERE oc.tenant_id = a.tenant_id) st ON true
  LEFT JOIN LATERAL (SELECT r.paid_on, r.net_cents cents FROM rc r WHERE r.tenant_id = a.tenant_id AND r.net_cents > 0 ORDER BY r.paid_on DESC, r.created_at DESC LIMIT 1) lp ON true
  LEFT JOIN LATERAL (SELECT
        EXISTS (SELECT 1 FROM payments x WHERE x.tenant_id = a.tenant_id AND lower(coalesce(x.status, '')) = 'pending' AND x.voided_at IS NULL
                  AND x.stripe_payment_intent_id IS NOT NULL AND a2_ny_date(x.created_at) BETWEEN d.as_of - 14 AND d.as_of) settling,
        coalesce((SELECT lower(coalesce(x.status, '')) = 'failed' FROM payments x
                  WHERE x.tenant_id = a.tenant_id AND x.stripe_payment_intent_id IS NOT NULL AND x.voided_at IS NULL
                    AND a2_ny_date(x.created_at) BETWEEN d.as_of - 30 AND d.as_of
                  ORDER BY x.created_at DESC LIMIT 1), false) failed,
        EXISTS (SELECT 1 FROM payment_returns r JOIN payments x ON x.id = r.payment_id WHERE x.tenant_id = a.tenant_id AND r.returned_on BETWEEN d.as_of - 30 AND d.as_of) returned) py ON true
  LEFT JOIN a3_credit_breakdown(d.as_of, NULL) cb ON cb.tenant_id = a.tenant_id
  WHERE is_landlord()
  ORDER BY coalesce(d.as_of - st.oldest, 0) DESC, a.open_cents DESC, a.tenant_name;
$function$

;
drop function if exists public.set_rent_due_day(uuid, int, date, text), public.late_fee_reaches(date, date, uuid, uuid);
-- Charges already dated the 2nd to the 5th stay correct; the old late-fee rule would reach them a month later.
CREATE OR REPLACE FUNCTION public.a2_generate_charges(p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(schedule_id uuid, tenant_id uuid, period text, outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
drop function if exists public.scheduled_job_health(timestamptz);
drop function if exists public.unsettled_rent_cents(uuid, uuid, date);
drop function if exists public.unconfirmed_rent_cents(uuid, uuid, date);
drop function if exists public.rent_is_past_due(date, date);
commit;
notify pgrst, 'reload schema';
