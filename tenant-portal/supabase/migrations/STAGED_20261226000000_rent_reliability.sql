-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261226000000_rent_reliability.sql
-- Release 3, rent collection and reliability (F-03, F-06, F-11, F-17, F-21, F-38). Apply after STAGED_20261225000000.
--   1. unsettled_rent_cents(): the one definition of "rent money on its way": every bank payment still pending, however
--      old, plus a submitted payment Modus is still confirming with Stripe. Late fees and Collections now use it.
--   2. rent_is_past_due(): rent is past due from the 6th, the day the late fee applies, not from the next month.
--   3. Late fees skip a lease on which every person is archived (moved out).
--   4. rent_reminder_log: one row per person per month, so a failed reminder is seen and retried.
--   5. job_runs: what each scheduled job did and when. scheduled_job_health() says which ones are overdue.
--   6. A signed-in user can't delete a payment, or change its amount, state, date, person or Stripe details.
-- No amount, late fee, grace period, due date, lease or existing row is changed. Safe to run twice.
begin;
set local lock_timeout = '5s';

-- 1 ─────────────────────────────────────────────────────────────────────────
-- A submission whose outcome isn't known yet (F-02). Left out once its payment is recorded, so it never counts twice.
create or replace function public.unconfirmed_rent_cents(p_tenant uuid, p_lease uuid, p_as_of date) returns bigint
language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(coalesce(k.amount_cents, substring(k.context from '^[^:]+:[^:]+:([0-9]+)')::bigint)), 0)::bigint
    from payment_idempotency_tokens k
   where k.status = 'pending' and a2_ny_date(k.created_at) <= p_as_of
     and case when p_lease is not null then k.lease_id = p_lease or (k.lease_id is null and k.tenant_id = p_tenant) else k.tenant_id = p_tenant end
     and not exists (select 1 from payments py where py.stripe_payment_intent_id = k.stripe_payment_intent_id);
$$;
create or replace function public.unsettled_rent_cents(p_tenant uuid, p_lease uuid, p_as_of date) returns bigint
language sql stable security definer set search_path to 'public' as $$
  select (coalesce((select sum(coalesce(py.amount_cents, round(py.amount * 100)::bigint)) from payments py
            where case when p_lease is not null then py.lease_id = p_lease else py.tenant_id = p_tenant end
              and coalesce(a2_cat(py.category), 'rent') = 'rent' and lower(coalesce(py.status, '')) = 'pending'
              and py.voided_at is null and py.stripe_payment_intent_id is not null and a2_ny_date(py.created_at) <= p_as_of), 0)
        + unconfirmed_rent_cents(p_tenant, p_lease, p_as_of))::bigint;
$$;

-- 2 ─────────────────────────────────────────────────────────────────────────
-- Rent due on the 1st can be paid through the 5th; the fee is added on the 6th (a2_assess_late_fees).
create or replace function public.rent_is_past_due(p_due date, p_on date) returns boolean language sql immutable set search_path to 'public' as $$
  select p_due < date_trunc('month', p_on)::date or p_on > p_due + 4;
$$;

revoke all on function public.unsettled_rent_cents(uuid, uuid, date), public.unconfirmed_rent_cents(uuid, uuid, date),
  public.rent_is_past_due(date, date) from public, anon, authenticated;
grant execute on function public.unsettled_rent_cents(uuid, uuid, date), public.unconfirmed_rent_cents(uuid, uuid, date),
  public.rent_is_past_due(date, date) to service_role;

-- Change only the named lines of the live functions. Stops if any of them is not the reviewed text.
do $$
declare
  nl constant text := chr(10);
  src text; was text;

begin
  -- Late fees: the pending total, and archived homes.
  src := replace(pg_get_functiondef('public.a2_assess_late_fees_at(date,boolean)'::regprocedure), chr(13), '');
  if position('unsettled_rent_cents' in src) = 0 then
    if md5(src) <> '804a57e003e4f1f85975756aa208d832' then raise exception 'a2_assess_late_fees_at differs from the reviewed version; stop and compare before applying'; end if;
    src := regexp_replace(src, '      IF r\.lease IS NOT NULL THEN\n        SELECT coalesce\(sum.*?      END IF;\n',
      '      -- Every payment still on its way counts, whatever its age (F-03).' || nl || '      v_pending := unsettled_rent_cents(r.t, r.lease, p_as_of);' || nl);
    was := src;
    src := replace(src, '      AND NOT coalesce(tn_direct.archived, false)' || nl,
      '      AND NOT coalesce(tn_direct.archived, false)' || nl ||
      '      AND (o.lease_id IS NULL OR EXISTS (SELECT 1 FROM lease_tenants lh JOIN tenants th ON th.id = lh.tenant_id' || nl ||
      '                                         WHERE lh.lease_id = o.lease_id AND NOT coalesce(th.archived, false)))' || nl);
    if src = was or position('unsettled_rent_cents' in src) = 0 or position('p_as_of - 14' in src) > 0 then raise exception 'a2_assess_late_fees_at could not be changed'; end if;
    execute src;
  end if;

  -- Pay Rent: what counts as past due, and the unconfirmed amount beside the pending one. No amount owed changes.
  src := replace(pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure), chr(13), '');
  if position('unconfirmed_cents' in src) = 0 then
    if md5(src) <> '8da70779dc95a7d7f16944ac7455806a' then raise exception 'a2_pay_rent_internal differs from the reviewed version; stop and compare before applying'; end if;
    was := src;
    src := replace(src, '''past_due'',     o.due_date < v_first', '''past_due'',     rent_is_past_due(o.due_date, v_today)');
    if src = was then raise exception 'a2_pay_rent_internal line text not found'; end if;
    was := src;
    src := replace(src, 'o.cat = ''rent'' AND o.due_date < v_first)', 'o.cat = ''rent'' AND rent_is_past_due(o.due_date, v_today))');
    if src = was then raise exception 'a2_pay_rent_internal total text not found'; end if;
    was := src;
    src := regexp_replace(src, '(    ''stale_pending_cents'', +v_pending_stale,\n)',
      '\1    ''unconfirmed_cents'',    unconfirmed_rent_cents(p_tenant, v_lease_id, v_today),' || nl);
    if src = was then raise exception 'a2_pay_rent_internal result text not found'; end if;
    execute src;
  end if;

  -- Collections: "settling" with the same definition, for everyone on the lease.
  src := replace(pg_get_functiondef('public.a3_collections(date,text,uuid)'::regprocedure), chr(13), '');
  if position('unsettled_rent_cents' in src) = 0 then
    was := src;
    src := replace(src, 'a2_ny_date(x.created_at) BETWEEN d.as_of - 14 AND d.as_of) settling',
      'a2_ny_date(x.created_at) <= d.as_of)' || nl || '          OR unsettled_rent_cents(a.tenant_id, lease_current_for_tenant(a.tenant_id), d.as_of) > 0 settling');
    if src = was then raise exception 'a3_collections text not found'; end if;
    execute src;
  end if;
end $$;

-- 4 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.rent_reminder_log (
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  status text not null check (status in ('sent', 'failed', 'unconfirmed', 'no_email', 'balance_unknown')),
  amount_cents bigint, attempts int not null default 0, email_id text, error text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (month, tenant_id)
);

-- 5 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.job_runs (
  id bigint generated always as identity primary key,
  job text not null, started_at timestamptz not null default now(), finished_at timestamptz,
  ok boolean, detail jsonb
);
create index if not exists job_runs_latest on public.job_runs (job, started_at desc);

alter table public.rent_reminder_log enable row level security;
alter table public.job_runs enable row level security;
revoke all on public.rent_reminder_log, public.job_runs from public, anon, authenticated;
grant select on public.rent_reminder_log, public.job_runs to authenticated;
grant all on public.rent_reminder_log, public.job_runs to service_role;
drop policy if exists rent_reminder_log_owner on public.rent_reminder_log;
create policy rent_reminder_log_owner on public.rent_reminder_log for select to authenticated using (is_landlord());
drop policy if exists job_runs_owner on public.job_runs;
create policy job_runs_owner on public.job_runs for select to authenticated using (is_landlord());

-- When each job last had to run (New York time, two hours after its scheduled time) and whether it did.
-- state: ok | failed | missed. A job is not called missed for a time before Modus started recording runs.
create or replace function public.scheduled_job_health(p_now timestamptz default now())
returns table(job text, due_at timestamptz, last_ok_at timestamptz, state text)
language plpgsql stable security definer set search_path to 'public' as $$
declare v_since timestamptz;
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized'; end if;
  select min(r.started_at) into v_since from job_runs r;
  return query
  with jobs(name, d) as (values ('daily-recap', null::int), ('late-rent-reminder', 5), ('autopay-collect', 1)),
  due as (   -- schedules are in UTC (vercel.json): 12:00 daily, 14:00 on the 5th, 14:00 on the 1st
    select j.name, case when j.d is null then (select max(x) from generate_series(date_trunc('day', p_now at time zone 'UTC') - interval '1 day', date_trunc('day', p_now at time zone 'UTC'), interval '1 day') g, lateral (select g + interval '12 hours') s(x) where (x at time zone 'UTC') + interval '2 hours' <= p_now)
      else (select max(x) from generate_series(date_trunc('month', p_now at time zone 'UTC') - interval '1 month', date_trunc('month', p_now at time zone 'UTC'), interval '1 month') g, lateral (select g + make_interval(days => j.d - 1, hours => 14)) s(x) where (x at time zone 'UTC') + interval '2 hours' <= p_now) end at time zone 'UTC' as at
    from jobs j)
  select due.name, due.at,
         (select max(r.finished_at) from job_runs r where r.job = due.name and r.ok),
         case when exists (select 1 from job_runs r where r.job = due.name and r.ok and r.started_at >= due.at - interval '10 minutes') then 'ok'
              when exists (select 1 from job_runs r where r.job = due.name and r.started_at >= due.at - interval '10 minutes') then 'failed'
              when v_since is null or v_since > due.at then 'ok'
              else 'missed' end
    from due;
end $$;
revoke all on function public.scheduled_job_health(timestamptz) from public, anon;
grant execute on function public.scheduled_job_health(timestamptz) to authenticated, service_role;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Direct writes from a browser only (PostgREST role). Stripe, the jobs and the void/refund functions run as other roles.
create or replace function public.payments_keep_history() returns trigger language plpgsql security invoker set search_path to 'public' as $$
begin
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    raise exception 'A recorded payment can''t be deleted. Void it with a reason instead.' using errcode = '42501';
  end if;
  -- What the Income Statement's "fix" window sets: what it was for, the unit, and a date that was never entered.
  if (to_jsonb(new) - '{category,unit_id,paid_at}'::text[]) is distinct from (to_jsonb(old) - '{category,unit_id,paid_at}'::text[])
     or (old.paid_at is not null and new.paid_at is distinct from old.paid_at) then
    raise exception 'A recorded payment''s amount, date and status can''t be changed. Void it with a reason and record it again.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.payments_keep_history() from public, anon, authenticated;
drop trigger if exists aa_payments_keep_history on public.payments;
create trigger aa_payments_keep_history before update or delete on public.payments for each row execute function public.payments_keep_history();

commit;
notify pgrst, 'reload schema';
