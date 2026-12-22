-- Rollback of STAGED_20261223020000_bill_texts.sql. Queued bill texts that were not sent are dropped.
begin;
delete from modus_alerts.jobs where kind = 'owner_bill';
delete from public.property_bill_reminders where stage in ('due_15', 'coverage_15');
alter table public.property_bill_reminders drop constraint property_bill_reminders_stage_check;
alter table public.property_bill_reminders add constraint property_bill_reminders_stage_check check (stage in
  ('due_30', 'due_7', 'overdue', 'coverage_30', 'coverage_7'));
drop function if exists public.modus_owner_bill_alert(text);
alter table modus_alerts.jobs drop constraint jobs_kind_check;
alter table modus_alerts.jobs add constraint jobs_kind_check check (kind in
  ('test','message','maintenance','rent','owner_message','owner_ticket','owner_comment','owner_emergency','owner_unpaid'));
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.modus_claim_alert(text,uuid,text)'::regprocedure), E'\r', '');
  n := replace(d, $x$(j.kind in ('test','owner_bill') or$x$, $x$(j.kind='test' or$x$);
  if n = d then raise exception 'modus_claim_alert is not the version this rollback expects'; end if;
  execute n;
end $$;
commit;
