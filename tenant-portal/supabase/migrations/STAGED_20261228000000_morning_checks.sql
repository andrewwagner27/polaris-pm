-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261228000000_morning_checks.sql
-- Two read-only lists for the morning e-mail. Nothing is charged, sent, or changed by either.
--   1. rent_without_late_fee(): the month's full late-fee check runs once (normally the 6th). Rent that becomes unpaid
--      after it (a cleared payment that bounces, a voided cheque, a charge added late) gets no automatic fee until next
--      month's check. The owner is told, and decides; "Assess late fees" on the Money page adds the fee.
--   2. texts_not_sent(): texts that were queued but never went out (F-27). Counts only.
-- Apply after STAGED_20261226000000 (uses unsettled_rent_cents).
begin;
do $$ begin
  if to_regprocedure('public.unsettled_rent_cents(uuid,uuid,date)') is null then raise exception 'apply STAGED_20261226000000_rent_reliability first'; end if;
end $$;

create or replace function public.rent_without_late_fee(p_as_of date default null)
returns table(tenant_name text, unit_number text, rent_due_date date, open_cents bigint)
language plpgsql stable security definer set search_path to 'public' as $$
declare d date := coalesce(p_as_of, a2_today());
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized' using errcode = '42501'; end if;
  -- Before this month's full check, that check itself will look at everything.
  if not exists (select 1 from a2_late_fee_runs r where r.mode = 'full' and date_trunc('month', r.as_of) = date_trunc('month', d)) then return; end if;
  return query
  select coalesce(tn.name, (select t2.name from lease_tenants lt join tenants t2 on t2.id = lt.tenant_id where lt.lease_id = o.lease_id order by lt.tenant_id limit 1))::text,
         u.unit_number::text, o.due_date, o.open_cents::bigint
    from a2_open_charges_internal(d, null) o
    left join tenants tn on tn.id = o.tenant_id
    left join units u on u.id = coalesce(o.unit_id, tn.unit_id)
   where o.cat = 'rent' and o.open_cents > 0 and o.source <> 'opening_balance' and late_fee_reaches(o.due_date, date_trunc('month', d)::date, o.lease_id, o.tenant_id)
     and not coalesce(tn.archived, false)
     and (o.lease_id is null or exists (select 1 from lease_tenants lt join tenants t2 on t2.id = lt.tenant_id where lt.lease_id = o.lease_id and not coalesce(t2.archived, false)))
     -- A fee that was charged, or charged and then waived, is already decided.
     and not exists (select 1 from tenant_charges f where f.source = 'late_fee' and f.rent_charge_id = o.charge_id)
     and not exists (select 1 from a2_late_fee_exemptions e where e.revoked_at is null and o.due_date >= e.due_from and (e.due_through is null or o.due_date <= e.due_through)
                       and (e.tenant_id = o.tenant_id or exists (select 1 from lease_tenants lt where lt.lease_id = o.lease_id and lt.tenant_id = e.tenant_id)))
     -- Waiting on a bank payment: the daily check looks at these again by itself.
     and coalesce((select a.outcome from a2_late_fee_audit a where a.rent_charge_id = o.charge_id order by a.id desc limit 1), '') not like 'deferred:%'
     and unsettled_rent_cents(o.tenant_id, o.lease_id, d) < o.open_cents
   order by 2, 3;
end $$;
revoke all on function public.rent_without_late_fee(date) from public, anon;
grant execute on function public.rent_without_late_fee(date) to authenticated, service_role;

create or replace function public.texts_not_sent(p_since timestamptz)
returns table(audience text, n bigint)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized' using errcode = '42501'; end if;
  return query select case when j.kind like 'owner\_%' then 'owner' else 'tenant' end, count(*)
    from modus_alerts.jobs j where j.created_at >= p_since and j.kind <> 'test'
     and (j.state in ('skipped', 'failed', 'unknown') or (j.state in ('pending', 'claimed') and j.created_at < now() - interval '20 minutes'))
   group by 1 order by 1;
end $$;
revoke all on function public.texts_not_sent(timestamptz) from public, anon;
grant execute on function public.texts_not_sent(timestamptz) to authenticated, service_role;
commit;
notify pgrst, 'reload schema';
