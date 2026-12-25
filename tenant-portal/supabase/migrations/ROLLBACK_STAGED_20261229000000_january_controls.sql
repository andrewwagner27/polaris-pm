-- Undo STAGED_20261229000000_january_controls. Put the previous website and payment functions back first.
-- Refuses while payments are paused: undoing it would switch online payments back on without anyone deciding to.
begin;
do $$ begin if to_regprocedure('public.payment_problem_history()') is not null then raise exception 'undo STAGED_20261230000000_payment_problems first'; end if; end $$;
set local lock_timeout = '5s';
do $$ begin if online_payments_paused() then raise exception 'Online payments are paused. Resume them first, or leave this in place.'; end if; end $$;
drop function public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text);
alter function public.begin_payment_submission_unpaused(uuid, uuid, uuid, bigint, text, text, text) rename to begin_payment_submission;
grant execute on function public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text) to service_role;
drop function public.acquire_payment_token(uuid, text, uuid);
alter function public.acquire_payment_token_unpaused(uuid, text, uuid) rename to acquire_payment_token;
grant execute on function public.acquire_payment_token(uuid, text, uuid) to service_role;
drop function public.rent_position(text), public.money_items_to_review(), public.home_owes_cents(uuid, uuid), public.money_check_latest(),
  public.set_online_payments_paused(boolean, text), public.online_payments_status(), public.online_payments_paused();
-- Credits already issued stay on their lease, where they count.
CREATE OR REPLACE FUNCTION public.a3_issue_rental_credit(p_tenant uuid, p_amount_cents bigint, p_reason text, p_applies_from date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_unit uuid; v_prop uuid; v_id uuid; v_today date := a2_today(); v_from date;
BEGIN
  PERFORM a2_require_landlord();
  PERFORM a2_require_active();
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN RAISE EXCEPTION 'A3: a rental credit must be greater than zero'; END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'A3: a reason is required for a rental credit'; END IF;
  SELECT t.unit_id, u.property_id INTO v_unit, v_prop FROM tenants t LEFT JOIN units u ON u.id = t.unit_id WHERE t.id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'A3: tenant not found'; END IF;
  v_from := coalesce(p_applies_from, (date_trunc('month', v_today) + interval '1 month')::date);
  -- Next month's rent or later, so a credit can never be aimed at rent already due and settle arrears.
  IF v_from < (date_trunc('month', v_today) + interval '1 month')::date THEN
    RAISE EXCEPTION 'A3: a rental credit applies to next month''s rent or later';
  END IF;
  INSERT INTO tenant_charges (tenant_id, unit_id, property_id, category, amount_cents, charge_date, due_date, source, memo, applies_from)
  VALUES (p_tenant, v_unit, v_prop, 'Rent', -p_amount_cents, v_today, v_from, 'rental_credit', btrim(p_reason), v_from)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
-- Returns already undone stay undone, and their history is kept: payment_returns_undone and the wider list of Stripe history kinds
-- stay. So does a3_return_guard, which reads that history so an old message can't record the return again.
drop function public.undo_payment_return(uuid, text, timestamptz);
CREATE OR REPLACE FUNCTION public.a3_book_txn_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A3: book transactions cannot be deleted; void them'; END IF;
  IF OLD.voided_at IS NOT NULL THEN RAISE EXCEPTION 'A3: this transaction is already void'; END IF;
  IF (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') <> (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'A3: book transactions are immutable; void and re-enter';
  END IF;
  RETURN NEW;
END;
$function$;
drop table public.money_check_results, public.online_payments_pause;
commit;
notify pgrst, 'reload schema';
