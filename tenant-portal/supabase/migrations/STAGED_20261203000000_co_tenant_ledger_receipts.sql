-- =============================================================================
-- STAGED (NOT APPLIED) — co-tenant ledger shows the shared lease's Rent receipts
-- Prepared: 2026-12-03 overnight QA.  Requires owner approval before production.
--
-- DEFECT (reproduced against a local database built from the repo migrations):
--   a2_applications (lease boundary migration, Part 1) pools Rent receipts from
--   EVERY lease member against the shared lease Rent charges, but
--   a2_tenant_ledger lists payment rows only WHERE r.tenant_id = <caller>.
--   When Jaida pays the $1,500 Unit 12 rent and it settles, Alisia's ledger shows
--   the Rent charge as "paid" but no payment row, so its running balance — which
--   tenant Home and Activity use as "Balance due" — stays at $1,500.
--   Pay Rent (a2_pay_rent_internal) correctly shows $0 payable, so the screens
--   disagree and Alisia sees a red "$1,500 Amount due".
--   While the payment is still processing nothing changes (pending payments are
--   never receipts), so production shows the correct state until it settles.
--
-- FIX: the ledger also lists Rent receipts (and their refunds/voids) made by the
--   caller's lease co-members, labelled "Paid by <name>".  This mirrors exactly
--   the pooling a2_applications already performs; no balances change anywhere
--   else.  Non-Rent payments of a co-tenant are never shown; no bank details are
--   exposed (only amount, date, payer name).
--
-- SAFETY: CREATE OR REPLACE of one STABLE read-only function, same signature,
--   grants preserved.  Rollback = re-run SECTION 8 of
--   20261201000000_lease_financial_boundary.sql.
-- =============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.a2_tenant_ledger(p_tenant uuid DEFAULT NULL)
RETURNS TABLE (seq bigint, event_date date, kind text, category text, description text,
               charge_cents bigint, payment_cents bigint, balance_cents bigint,
               ref_id uuid, status text, open_cents bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_t uuid := p_tenant; v_today date := a2_today(); v_mates uuid[];
BEGIN
  IF v_t IS NULL THEN
    SELECT t.id INTO v_t FROM tenants t
     WHERE t.user_id = auth.uid() ORDER BY t.created_at DESC NULLS LAST LIMIT 1;
  END IF;
  IF v_t IS NULL OR a2_cutover() IS NULL OR NOT a2_can_see_tenant(v_t) THEN RETURN; END IF;
  -- Other members of the caller's lease(s). Their Rent receipts are pooled against the shared
  -- lease Rent charges by a2_applications (Part 1), so they must appear here too, or the running
  -- balance of a co-tenant who did not pay never comes down.
  SELECT coalesce(array_agg(DISTINCT lt2.tenant_id), '{}') INTO v_mates
    FROM lease_tenants lt1 JOIN lease_tenants lt2 ON lt2.lease_id = lt1.lease_id
   WHERE lt1.tenant_id = v_t AND lt2.tenant_id <> v_t;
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
             END,
             CASE WHEN r.tenant_id <> v_t THEN 'Paid by ' || coalesce(payer.name, 'co-tenant') END),
           0, r.gross_cents, r.payment_id, 'received', NULL
      FROM a2_receipts(v_today) r
      JOIN payments p ON p.id = r.payment_id
      LEFT JOIN tenants payer ON payer.id = r.tenant_id
     WHERE r.tenant_id = v_t
        OR (r.cat = 'rent' AND r.tenant_id = ANY (v_mates))
    UNION ALL
    SELECT (rf.refunded_at AT TIME ZONE 'America/New_York')::date, 3, rf.created_at, 'refund', p.category,
           concat_ws(' · ', 'Refund', rf.reason, 'REVERSED: ' || rf.reversed_reason),
           CASE WHEN rf.reversed_at IS NULL THEN rf.amount_cents ELSE 0 END, 0, rf.id,
           CASE WHEN rf.reversed_at IS NULL THEN 'refunded' ELSE 'void' END, NULL
      FROM payment_refunds rf
      JOIN a2_receipts(v_today) r ON r.payment_id = rf.payment_id
      JOIN payments p ON p.id = rf.payment_id
     WHERE (r.tenant_id = v_t OR (r.cat = 'rent' AND r.tenant_id = ANY (v_mates)))
       AND (rf.refunded_at AT TIME ZONE 'America/New_York')::date <= v_today
    UNION ALL
    SELECT (p.paid_at AT TIME ZONE 'America/New_York')::date, 2, p.created_at, 'void_payment', p.category,
           concat_ws(' · ', 'Payment', p.category, 'VOID: ' || p.void_reason),
           0::bigint, 0::bigint, p.id, 'void', NULL::bigint
      FROM payments p
     WHERE (p.tenant_id = v_t OR (a2_cat(p.category) = 'rent' AND p.tenant_id = ANY (v_mates)))
       AND p.voided_at IS NOT NULL AND p.paid_at IS NOT NULL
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

COMMIT;
