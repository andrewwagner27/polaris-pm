-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261223020000_bill_texts.sql
-- Insurance and property tax reminders also text the owner (owner decision 2026-12-22), through the existing owner
-- text queue (modus_alerts), so the same consent, opt-out (STOP) and owner-only rules apply. The text is a fixed
-- sentence with no names or amounts; the e-mail has the details.
--   1. A new job kind, owner_bill.
--   2. public.modus_owner_bill_alert(event): queues one owner_bill text per event (the same event is queued once).
--      Only when owner texts are on (mode owner or live) and the owner has agreed to them.
--   3. Reminders also at 15 days (owner decision 2026-12-22: 30, 15 and 7 days): two more stages in
--      property_bill_reminders. Needs STAGED_20261223010000_property_bills.
--   4. modus_claim_alert sends an owner_bill job without a unit: a bill belongs to a property, not a tenant's unit.
--      Edited in place; refuses to run if the live function differs from the reviewed version.
-- Nothing else changes: tenant texts, other owner texts, quiet rules and the dispatcher are untouched.
begin;

do $$ begin
  if to_regclass('public.property_bill_reminders') is null then raise exception 'apply STAGED_20261223010000_property_bills first'; end if;
end $$;
alter table public.property_bill_reminders drop constraint property_bill_reminders_stage_check;
alter table public.property_bill_reminders add constraint property_bill_reminders_stage_check check (stage in
  ('due_30', 'due_15', 'due_7', 'overdue', 'coverage_30', 'coverage_15', 'coverage_7'));

alter table modus_alerts.jobs drop constraint jobs_kind_check;
alter table modus_alerts.jobs add constraint jobs_kind_check check (kind in
  ('test','message','maintenance','rent','owner_message','owner_ticket','owner_comment','owner_emergency','owner_unpaid','owner_bill'));

create function public.modus_owner_bill_alert(p_event text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if coalesce(p_event, '') !~ '^property-bills/[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid alert'; end if;
  insert into modus_alerts.jobs (owner_id, event_key, kind, consent_at)
  select c.owner_id, p_event, 'owner_bill', c.consent_at from modus_alerts.config c
   where c.mode in ('owner', 'live') and c.consent_at is not null
  on conflict do nothing;
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function public.modus_owner_bill_alert(text) from public, anon, authenticated;
grant execute on function public.modus_owner_bill_alert(text) to service_role;

do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.modus_claim_alert(text,uuid,text)'::regprocedure), E'\r', '');
  -- Owner-only mode must already accept every owner_ kind (STAGED_20261219200000_owner_activity_texts).
  if position($x$kind like 'owner\_%'$x$ in d) = 0
     or position($x$kind like 'owner\_%'$x$ in replace(pg_get_functiondef('modus_alerts.wake_owner()'::regprocedure), E'\r', '')) = 0 then
    raise exception 'apply STAGED_20261219200000_owner_activity_texts first';
  end if;
  n := replace(d, $x$if j.created_at>now()-interval '15 minutes' and (j.kind='test' or$x$,
                  $x$if j.created_at>now()-interval '15 minutes' and (j.kind in ('test','owner_bill') or$x$);
  if n = d then raise exception 'modus_claim_alert differs from the reviewed version'; end if;
  execute n;
end $$;
commit;
