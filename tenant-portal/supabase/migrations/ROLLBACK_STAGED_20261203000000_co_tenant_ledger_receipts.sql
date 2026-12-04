-- ROLLBACK for STAGED_20261203000000_co_tenant_ledger_receipts.sql
-- Restores a2_tenant_ledger exactly as defined by 20261201000000_lease_financial_boundary.sql
-- (generated with pg_get_functiondef from a database built from the repo migrations).
BEGIN;
CREATE OR REPLACE FUNCTION public.a2_tenant_ledger(p_tenant uuid DEFAULT NULL::uuid)
 RETURNS TABLE(seq bigint, event_date date, kind text, category text, description text, charge_cents bigint, payment_cents bigint, balance_cents bigint, ref_id uuid, status text, open_cents bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$

;
COMMIT;
