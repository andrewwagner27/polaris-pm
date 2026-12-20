-- STAGED (NOT APPLIED until the owner approves).
-- One Pay Rent payment covers everything due on the account (owner decision 2026-12-19: one bank charge).
-- 1. Late fees and other charges owned by a lease can be paid. Only Rent was matched by lease, so a recorded late-fee
--    payment never cleared the fee.
-- 2. When a Pay Rent payment is more than the rent due, the rest is recorded against the other open charges
--    (payment_application_pins), oldest first. Rent is always covered first. The payment itself stays one Rent payment:
--    one bank debit, one journal entry (rent income).
-- 3. a2_pay_rent_internal also returns other_charges, other_payable_cents and total_payable_cents. payable_cents is
--    still rent only, so reminders, late fees and autopay do not change.
-- 4. A roommate's payment toward a shared late fee shows in everyone's ledger, as shared rent already does.
-- Deploy create-payment-intent after this. Refuses to run if a function differs from the reviewed version.
begin;
do $$ begin
  if (select md5(regexp_replace(prosrc, '\s+', '', 'g')) from pg_proc where oid = 'public.a2_applications(date,uuid)'::regprocedure) <> 'bd2a2a99abd0f9ff660543eac6637a3e'
    then raise exception 'a2_applications differs from the reviewed version'; end if;
end $$;

CREATE OR REPLACE FUNCTION public.a2_applications(p_as_of date, p_tenant uuid DEFAULT NULL::uuid)
 RETURNS TABLE(tenant_id uuid, cat text, charge_id uuid, payment_id uuid, credit_charge_id uuid, credit_property_id uuid, amount_cents bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  g   record; pin record;
  c_id   uuid[];    c_rem   bigint[];
  k_pay  uuid[];    k_chg   uuid[];    k_prop uuid[];    k_rem bigint[];
  k_payer uuid[];  -- payer's tenant_id for each receipt slot
  i int; j int; a bigint;
  x record;
  xp jsonb := '{}';  -- cents of a Rent payment already used by Part 0, per payment
  xc jsonb := '{}';  -- cents of a charge already covered by Part 0, per charge
  lu jsonb := '{}';  -- cents of a non-Rent receipt already used on lease charges, per payment
BEGIN
  IF a2_cutover() IS NULL THEN RETURN; END IF;

  -- ── Part 0: the part of one Pay Rent payment that covers other charges ──
  -- a2_pin_pay_rent recorded it when the payment was made. It is the only way money crosses categories.
  IF EXISTS (SELECT 1 FROM payment_application_pins) THEN
    FOR x IN
      SELECT pp.payment_id pid, pp.charge_id cid, pp.amount_cents amt, r.net_cents net,
             r.tenant_id payer, r.property_id prop, tc.amount_cents camt
        FROM payment_application_pins pp
        JOIN a2_receipts(p_as_of) r ON r.payment_id = pp.payment_id AND r.cat = 'rent' AND r.net_cents > 0
        JOIN tenant_charges tc ON tc.id = pp.charge_id
       WHERE a2_cat(tc.category) <> 'rent' AND tc.amount_cents > 0 AND tc.charge_date <= p_as_of
         AND (tc.voided_at IS NULL
              OR (tc.voided_at AT TIME ZONE 'America/New_York')::date > p_as_of)
         AND (p_tenant IS NULL OR r.tenant_id = p_tenant OR tc.tenant_id = p_tenant
              OR EXISTS (SELECT 1 FROM lease_tenants l1 JOIN lease_tenants l2 ON l2.lease_id = l1.lease_id
                          WHERE l1.tenant_id = r.tenant_id AND l2.tenant_id = p_tenant))
       ORDER BY r.paid_on, pp.created_at, pp.payment_id, tc.due_date, pp.charge_id
    LOOP
      a := least(x.amt, x.net  - coalesce((xp->>x.pid::text)::bigint, 0),
                        x.camt - coalesce((xc->>x.cid::text)::bigint, 0));
      IF a > 0 THEN
        xp := xp || jsonb_build_object(x.pid, coalesce((xp->>x.pid::text)::bigint, 0) + a);
        xc := xc || jsonb_build_object(x.cid, coalesce((xc->>x.cid::text)::bigint, 0) + a);
        tenant_id := x.payer; cat := 'rent'; charge_id := x.cid; payment_id := x.pid;
        credit_charge_id := NULL; credit_property_id := x.prop; amount_cents := a; RETURN NEXT;
      END IF;
    END LOOP;
  END IF;

  -- ── Part 1: Lease-owned charges, every category (Rent, late fees) ───────
  FOR g IN
    SELECT DISTINCT tc.lease_id AS lid, a2_cat(tc.category) AS c
    FROM tenant_charges tc
    WHERE tc.lease_id IS NOT NULL
      AND (p_tenant IS NULL
           OR EXISTS (SELECT 1 FROM lease_tenants lt
                      WHERE lt.lease_id = tc.lease_id AND lt.tenant_id = p_tenant))
    ORDER BY 1, 2
  LOOP
    SELECT coalesce(array_agg(tc.id ORDER BY tc.due_date, tc.created_at, tc.id), '{}'),
           coalesce(array_agg(tc.amount_cents - coalesce((xc->>tc.id::text)::bigint, 0) ORDER BY tc.due_date, tc.created_at, tc.id), '{}')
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
               r.net_cents - coalesce((xp->>r.payment_id::text)::bigint, 0) - coalesce((lu->>r.payment_id::text)::bigint, 0) amt, r.tenant_id payer
          FROM a2_receipts(p_as_of) r
         WHERE r.tenant_id IN (
                 SELECT lt.tenant_id FROM lease_tenants lt WHERE lt.lease_id = g.lid)
           AND r.cat = g.c AND r.net_cents > coalesce((xp->>r.payment_id::text)::bigint, 0) + coalesce((lu->>r.payment_id::text)::bigint, 0)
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
        IF g.c <> 'rent' AND k_pay[j] IS NOT NULL THEN
          lu := lu || jsonb_build_object(k_pay[j], coalesce((lu->>k_pay[j]::text)::bigint, 0) + a);
        END IF;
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
        IF g.c <> 'rent' AND k_pay[j] IS NOT NULL THEN
          lu := lu || jsonb_build_object(k_pay[j], coalesce((lu->>k_pay[j]::text)::bigint, 0) + a);
        END IF;
        END IF;
      END LOOP;
      IF k_rem[j] > 0 AND (g.c = 'rent' OR k_pay[j] IS NULL) THEN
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
           coalesce(array_agg(tc.amount_cents - coalesce((xc->>tc.id::text)::bigint, 0) ORDER BY tc.due_date, tc.created_at, tc.id), '{}')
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
               r.paid_on d, r.created_at ca, r.payment_id k,
               r.net_cents - coalesce((xp->>r.payment_id::text)::bigint, 0) - coalesce((lu->>r.payment_id::text)::bigint, 0) amt
          FROM a2_receipts(p_as_of) r
         WHERE r.tenant_id = g.t AND r.cat = g.c
           AND r.net_cents > coalesce((xp->>r.payment_id::text)::bigint, 0) + coalesce((lu->>r.payment_id::text)::bigint, 0)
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
$function$;

do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$  v_applied bigint; v_waiting bigint; v_route boolean;$x$, $x$  v_applied bigint; v_waiting bigint; v_route boolean;
  v_others jsonb; v_others_open bigint; v_pending_other bigint; v_rent_left bigint;$x$);
  if n = d then raise exception 'a2_pay_rent_internal differs from the reviewed version (variables)'; end if;
  d := n;
  n := replace(d, $x$  RETURN jsonb_build_object(
    'ledger_active',          true,$x$, $x$-- Other charges due today (late fee, a one-off parking or pet charge), less what a payment still clearing already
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
    'total_payable_cents',    v_rent_left + v_others_open,$x$);
  if n = d then raise exception 'a2_pay_rent_internal differs from the reviewed version (result)'; end if;
  d := n;
  n := regexp_replace(d, '''payable_cents'',(\s+)greatest\(v_open - v_pending, 0\)', '''payable_cents'',\1v_rent_left');
  if n = d then raise exception 'a2_pay_rent_internal differs from the reviewed version (payable)'; end if;
  execute n;

  d := replace(pg_get_functiondef('public.a2_tenant_ledger(uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$v_mates uuid[];$x$, $x$v_mates uuid[]; v_shared uuid[];$x$);
  if n = d then raise exception 'a2_tenant_ledger differs from the reviewed version (variables)'; end if;
  d := n;
  n := replace(d, $x$  RETURN QUERY
  WITH oc AS$x$, $x$  -- Receipts of any category that went to a charge the whole lease owes (a shared late fee).
  SELECT coalesce(array_agg(DISTINCT a.payment_id), '{}') INTO v_shared
    FROM a2_applications(v_today, v_t) a JOIN tenant_charges tc ON tc.id = a.charge_id
   WHERE a.payment_id IS NOT NULL AND tc.lease_id IS NOT NULL;
  RETURN QUERY
  WITH oc AS$x$);
  if n = d then raise exception 'a2_tenant_ledger differs from the reviewed version (body)'; end if;
  d := n;
  n := replace(d, $x$(r.cat = 'rent' AND r.tenant_id = ANY (v_mates))$x$, $x$((r.cat = 'rent' OR r.payment_id = ANY (v_shared)) AND r.tenant_id = ANY (v_mates))$x$);
  if n = d then raise exception 'a2_tenant_ledger differs from the reviewed version (roommates)'; end if;
  execute n;
end $$;

-- Runs once, when a Pay Rent payment is recorded. Never blocks the record: the bank debit has already been submitted.
create function public.a2_pin_pay_rent() returns trigger
language plpgsql security definer set search_path = public as $$
declare due jsonb; c record; v_left bigint; v_take bigint;
begin
  due := a2_pay_rent_internal(new.tenant_id);
  if not coalesce((due->>'ledger_active')::boolean, false) then return null; end if;
  -- due already counts this payment as pending rent; take it back out to see the rent it found.
  v_left := new.amount_cents - least(new.amount_cents, greatest((due->>'open_rent_cents')::bigint
            - ((due->>'pending_cents')::bigint - (due->>'pending_other_cents')::bigint - new.amount_cents), 0));
  for c in select (e->>'charge_id')::uuid id, (e->>'open_cents')::bigint open_cents
             from jsonb_array_elements(due->'other_charges') with ordinality t(e, o) order by o loop
    exit when v_left <= 0;
    v_take := least(v_left, c.open_cents);
    insert into payment_application_pins (payment_id, charge_id, amount_cents) values (new.id, c.id, v_take);
    v_left := v_left - v_take;
  end loop;
  return null;
exception when others then
  perform a1_note('payment', new.id, 'pay_rent_split_failed', 'error', left(sqlerrm, 500));
  return null;
end $$;
revoke all on function public.a2_pin_pay_rent() from public, anon, authenticated;
create trigger a2_pin_pay_rent after insert on public.payments for each row
  when (new.origin = 'tenant_pay_rent' and lower(new.status) = 'pending') execute function public.a2_pin_pay_rent();
commit;
