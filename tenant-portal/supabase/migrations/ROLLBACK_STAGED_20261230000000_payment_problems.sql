-- Undo STAGED_20261230000000_payment_problems. Put the previous website and payment functions back first.
-- The records and decisions stay (payment_problems). Refuses while a home still needs a decision or has extra time to pay:
-- undoing it then would let the late fee be added without anyone deciding to.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from payment_problems x where (x.category <> 'tenant' and payment_problem_open(x)) or (x.decision = 'platform' and x.pay_by >= a2_today() and not payment_problem_settled(x)))
  then raise exception 'A refused payment still needs a decision, or a home still has extra time to pay. Settle that first, or leave this in place.'; end if;
end $$;
do $$
declare src text; was text; nl constant text := chr(10);
begin
  src := replace(pg_get_functiondef('public.a2_assess_late_fees_at(date,boolean)'::regprocedure), chr(13), ''); was := src;
  src := replace(src, '      ELSIF late_fee_hold(r.t, r.lease, r.due, p_as_of) IS NOT NULL THEN' || nl || '        outcome := late_fee_hold(r.t, r.lease, r.due, p_as_of);' || nl, '');
  if src = was then raise exception 'a2_assess_late_fees_at line text not found'; end if; execute src;
  src := replace(pg_get_functiondef('modus_alerts.rent_due(uuid)'::regprocedure), chr(13), ''); was := src;
  src := replace(src, 'if public.rent_reminder_hold(tid) is not null then return false; end if;' || nl || '  ', '');
  if src = was then raise exception 'modus_alerts.rent_due line text not found'; end if; execute src;
end $$;
drop trigger payment_slot_problem on public.payment_idempotency_tokens;
drop trigger payment_failed_problem on public.payments;
drop function public.money_items_to_review();
alter function public.money_items_to_review_base() rename to money_items_to_review;
grant execute on function public.money_items_to_review() to authenticated, service_role;
drop function public.payment_slot_problem(), public.payment_failed_problem(), public.payment_problem_history(), public.review_payment_problem(uuid, text, date, text),
  public.rent_reminder_hold(uuid), public.late_fee_hold(uuid, uuid, date, date), public.record_payment_problem(text, uuid, bigint, text, text, text, timestamptz),
  public.payment_problem_open(payment_problems), public.payment_problem_settled(payment_problems), public.same_home(uuid, uuid, uuid, uuid), public.is_platform_payment_code(text);
commit;
notify pgrst, 'reload schema';
