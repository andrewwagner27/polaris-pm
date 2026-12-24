-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261230000000_payment_problems.sql
-- When Stripe refused a payment outright, only the tenant saw it: management was not told, and the $50 late fee was still
-- added on the 6th even if the fault was Modus's or Stripe's.
--   1. payment_problems: one lasting record per refused attempt, with its cause and management's decision.
--   2. The review list shows one line per home until it is paid or decided.
--   3. The late fee waits while such an attempt, made in time, needs a decision, during extra time management gave, and
--      while online payments are paused. It is never waived: the daily check looks again, as it does for a pending payment.
--   4. The reminder on the 5th (e-mail and text) skips the same homes; the owner's e-mail names them.
-- No amount owed, payment, charge or existing fee is changed. Nothing here retries, debits, refunds or transfers.
-- Apply after STAGED_20261229000000.
begin;
do $$ begin
  if to_regprocedure('public.online_payments_paused()') is null then raise exception 'apply STAGED_20261229000000_january_controls first'; end if;
end $$;

-- 1 ─────────────────────────────────────────────────────────────────────────
-- Kept by a rollback, so the record is never lost.
create table if not exists public.payment_problems (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique,                 -- the attempt (submission, slot or payment): reported twice, kept once
  tenant_id uuid references public.tenants(id) on delete set null,
  lease_id uuid references public.leases(id) on delete set null,
  unit_id uuid references public.units(id) on delete set null,
  amount_cents bigint,
  category text not null check (category in ('tenant', 'platform', 'unknown')),
  code text not null, stripe_payment_intent_id text,
  attempted_at timestamptz not null default now(), created_at timestamptz not null default now(),
  decision text check (decision in ('platform', 'tenant')), pay_by date, decided_at timestamptz,
  decisions jsonb not null default '[]',    -- every decision, oldest first
  check ((decision = 'platform') = (pay_by is not null) or decision is null)
);
create index if not exists payment_problems_home on public.payment_problems (lease_id, tenant_id, attempted_at desc);
alter table public.payment_problems enable row level security;
revoke all on public.payment_problems from public, anon, authenticated;
grant select on public.payment_problems to service_role;

-- Codes that describe the Modus or Stripe account, not the tenant's bank. Same list: _shared/payment-problems.js.
create or replace function public.is_platform_payment_code(p_code text) returns boolean language sql immutable set search_path to 'public' as $$
  select coalesce(p_code in ('charge_exceeds_source_limit', 'charge_exceeds_transaction_limit', 'charge_exceeds_weekly_limit', 'account_invalid',
    'action_blocked', 'anomalous_money_movement_request', 'inactive_api_operation_confirmation_required', 'api_key_expired', 'platform_api_key_expired',
    'secret_key_required', 'capability_not_active', 'idempotency_key_in_use', 'livemode_mismatch', 'lock_timeout', 'payment_method_not_available',
    'payment_method_unactivated', 'platform_account_required', 'rate_limit', 'testmode_charges_only'), false);
$$;

-- The same home: everyone on the lease, or the tenant alone.
create function public.same_home(p_lease_a uuid, p_tenant_a uuid, p_lease_b uuid, p_tenant_b uuid) returns boolean language sql immutable set search_path to 'public' as $$
  select coalesce(p_lease_a = p_lease_b, false) or coalesce(p_tenant_a = p_tenant_b, false);
$$;

create function public.record_payment_problem(p_ref text, p_tenant uuid, p_amount bigint, p_cause text, p_code text,
  p_payment_intent text default null, p_at timestamptz default now()) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare v_lease uuid := lease_current_for_tenant(p_tenant); v_unit uuid; v_number text; v_owner text; v_earlier boolean; n int;
begin
  if not a2_is_service() then raise exception 'not authorized' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('payment-problem:' || coalesce(v_lease, p_tenant)::text, 0));   -- two roommates at once: one alert
  select u.id, u.unit_number, pr.owner_email into v_unit, v_number, v_owner
    from tenants t left join leases l on l.id = v_lease left join units u on u.id = coalesce(l.unit_id, t.unit_id) left join properties pr on pr.id = u.property_id where t.id = p_tenant;
  v_earlier := exists (select 1 from payment_problems x where same_home(x.lease_id, x.tenant_id, v_lease, p_tenant) and x.category <> 'tenant'
                         and x.decision is null and x.created_at > now() - interval '24 hours');
  insert into payment_problems (ref, tenant_id, lease_id, unit_id, amount_cents, category, code, stripe_payment_intent_id, attempted_at)
  values (left(p_ref, 200), p_tenant, v_lease, v_unit, p_amount, p_cause, left(p_code, 100), p_payment_intent, p_at) on conflict (ref) do nothing;
  get diagnostics n = row_count;
  -- notify: the first report for this home today that isn't about the tenant's own bank, and not the owner's own pause.
  return jsonb_build_object('recorded', true, 'notify', n > 0 and not v_earlier and p_cause <> 'tenant' and p_code <> 'paused', 'unit', v_number, 'owner_email', v_owner);
end $$;

-- Money sent or recorded for the home after the attempt covers it.
create function public.payment_problem_settled(p payment_problems) returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select sum(coalesce(n.amount_cents, round(n.amount * 100)::bigint)) from payments n where n.created_at > p.attempted_at and lower(n.status) in ('pending', 'paid')
    and n.voided_at is null and same_home(n.lease_id, n.tenant_id, p.lease_id, p.tenant_id)), 0) >= coalesce(p.amount_cents, 1);
$$;
create function public.payment_problem_open(p payment_problems) returns boolean language sql stable security definer set search_path to 'public' as $$
  select p.decision is null and p.tenant_id is not null and not payment_problem_settled(p)
     and exists (select 1 from tenants t where t.id = p.tenant_id and not coalesce(t.archived, false))
     and (select coalesce((d.j->>'total_payable_cents')::bigint, (d.j->>'payable_cents')::bigint, 0) from (select a2_pay_rent_internal(p.tenant_id) j) d) > 0;   -- includes next month's rent once it can be paid early
$$;

-- An outcome Modus could not learn, later settled as "no debit was made". Never stops the payment work it follows.
create function public.payment_slot_problem() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  begin
    insert into payment_problems (ref, tenant_id, lease_id, unit_id, amount_cents, category, code, stripe_payment_intent_id, attempted_at)
    select new.id::text, new.tenant_id, coalesce(new.lease_id, lease_current_for_tenant(new.tenant_id)), t.unit_id,
           coalesce(new.amount_cents, substring(new.context from '^[^:]+:[^:]+:([0-9]+)')::bigint),
           case when new.resolution in ('no_trace_in_stripe', 'never_sent') then 'platform' else 'unknown' end, new.resolution, new.stripe_payment_intent_id, new.created_at
      from tenants t where t.id = new.tenant_id on conflict (ref) do nothing;
  exception when others then raise warning 'payment problem not recorded: %', sqlerrm; end;
  return null;
end $$;
create trigger payment_slot_problem after update of status on public.payment_idempotency_tokens for each row
  when (old.status = 'pending' and new.status = 'failed' and new.resolution in ('no_trace_in_stripe', 'never_sent', 'canceled_in_stripe', 'released_by_owner'))
  execute function public.payment_slot_problem();

-- A payment that was accepted and then failed because of an account limit, not the tenant's bank.
create function public.payment_failed_problem() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  begin
    insert into payment_problems (ref, tenant_id, lease_id, unit_id, amount_cents, category, code, stripe_payment_intent_id, attempted_at)
    values (new.stripe_payment_intent_id, new.tenant_id, new.lease_id, new.unit_id, new.amount_cents, 'platform', new.failure_reason, new.stripe_payment_intent_id, new.created_at)
    on conflict (ref) do nothing;
  exception when others then raise warning 'payment problem not recorded: %', sqlerrm; end;
  return null;
end $$;
create trigger payment_failed_problem after update of status on public.payments for each row
  when (lower(old.status) = 'pending' and lower(new.status) = 'failed' and new.stripe_payment_intent_id is not null and is_platform_payment_code(new.failure_reason))
  execute function public.payment_failed_problem();

-- 2 ─────────────────────────────────────────────────────────────────────────
alter function public.money_items_to_review() rename to money_items_to_review_base;
revoke all on function public.money_items_to_review_base() from public, anon, authenticated, service_role;
create function public.money_items_to_review()
returns table(item text, unit_number text, property_name text, tenant_name text, payment_id uuid, stripe_payment_intent_id text,
              amount_cents bigint, owner_share_cents bigint, fee_cents bigint, since timestamptz, reason text, problem_id uuid, attempts int)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
  with p as materialized (select x.*, coalesce(x.lease_id, x.tenant_id) home from payment_problems x where payment_problem_open(x)),
  latest as (select distinct on (p.home) p.* from p order by p.home, array_position(array['platform', 'unknown', 'tenant'], p.category), p.attempted_at desc)
  select 'problem_' || l.category, u.unit_number::text, pr.name::text, t.name::text, null::uuid, l.stripe_payment_intent_id, l.amount_cents, 0::bigint, 0::bigint,
         (select min(a.attempted_at) from p a where a.home = l.home), l.code, l.id, (select count(*)::int from p a where a.home = l.home)
    from latest l join tenants t on t.id = l.tenant_id left join units u on u.id = l.unit_id left join properties pr on pr.id = u.property_id
  union all
  select b.*, null::uuid, null::int from money_items_to_review_base() b
   where not (b.item = 'failed' and exists (select 1 from payment_problems x where x.stripe_payment_intent_id = b.stripe_payment_intent_id and (x.decision is not null or payment_problem_open(x))))
  order by 10;
end $$;

-- Management's decision for a home. 'platform': our fault, no late fee until the day after p_pay_by. 'tenant': the usual rules apply.
create function public.review_payment_problem(p_problem uuid, p_decision text, p_pay_by date, p_note text) returns int
language plpgsql security definer set search_path to 'public' as $$
declare x payment_problems%rowtype; v_note text := left(btrim(coalesce(p_note, '')), 300); n int;
begin
  if not is_landlord() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_decision is null or p_decision not in ('platform', 'tenant') then raise exception 'Choose whose problem it was.'; end if;
  if length(v_note) < 5 then raise exception 'Please give a short reason.'; end if;
  if p_decision = 'platform' and (p_pay_by is null or p_pay_by < a2_today() or p_pay_by > a2_today() + 31) then raise exception 'Choose a new last day to pay, from today to 31 days ahead.'; end if;
  select * into x from payment_problems where id = p_problem;
  if not found then raise exception 'This payment problem was not found.'; end if;
  -- Every undecided attempt of the home, or this one again when a decision is changed.
  update payment_problems y set decision = p_decision, pay_by = case when p_decision = 'platform' then p_pay_by end, decided_at = now(),
         decisions = y.decisions || jsonb_build_object('decision', p_decision, 'pay_by', case when p_decision = 'platform' then p_pay_by end, 'note', v_note, 'at', now(), 'by', auth.uid())
   where y.id = x.id or (y.decision is null and same_home(y.lease_id, y.tenant_id, x.lease_id, x.tenant_id))
      or (x.decision is not null and y.decided_at = x.decided_at and same_home(y.lease_id, y.tenant_id, x.lease_id, x.tenant_id));
  get diagnostics n = row_count;
  return n;
end $$;

create function public.payment_problem_history() returns table(id uuid, unit_number text, tenant_name text, amount_cents bigint, category text, code text,
  attempted_at timestamptz, state text, decision text, pay_by date, decided_at timestamptz, decisions jsonb)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_landlord() then raise exception 'not authorized' using errcode = '42501'; end if;
  return query select x.id, u.unit_number::text, t.name::text, x.amount_cents, x.category, x.code, x.attempted_at,
      case when payment_problem_settled(x) then 'paid_since' when x.decision is not null then 'decided' when payment_problem_open(x) then 'open' else 'nothing_owed' end,
      x.decision, x.pay_by, x.decided_at, x.decisions
    from payment_problems x left join tenants t on t.id = x.tenant_id left join units u on u.id = x.unit_id
   where x.attempted_at > now() - interval '90 days' order by x.attempted_at desc limit 200;
end $$;

-- 3 ─────────────────────────────────────────────────────────────────────────
-- Why this rent's late fee has to wait, or null. Starts with 'deferred:' so the daily check looks at the charge again.
create function public.late_fee_hold(p_tenant uuid, p_lease uuid, p_due date, p_as_of date) returns text language sql stable security definer set search_path to 'public' as $$
  select case
    when online_payments_paused() then 'deferred: online payments are paused'
    when exists (select 1 from payment_problems x where same_home(x.lease_id, x.tenant_id, p_lease, p_tenant) and x.category <> 'tenant'
                   and a2_ny_date(x.attempted_at) >= p_due - 15 and not rent_is_past_due(p_due, a2_ny_date(x.attempted_at)) and payment_problem_open(x))
      then 'deferred: a refused payment needs your decision'
    when exists (select 1 from payment_problems x where same_home(x.lease_id, x.tenant_id, p_lease, p_tenant) and x.decision = 'platform' and x.pay_by >= p_as_of
                   and a2_ny_date(x.attempted_at) >= p_due - 15 and not rent_is_past_due(p_due, a2_ny_date(x.attempted_at)))
      then 'deferred: more time was given after a payment problem' end;
$$;
do $$
declare nl constant text := chr(10); src text := replace(pg_get_functiondef('public.a2_assess_late_fees_at(date,boolean)'::regprocedure), chr(13), ''); was text := src;
begin
  if position('late_fee_hold' in src) = 0 then
    if position('unsettled_rent_cents' in src) = 0 then raise exception 'a2_assess_late_fees_at is not the version from STAGED_20261226000000; stop and compare before applying'; end if;
    src := replace(src, '        outcome := ''deferred: payment in progress'';' || nl,
      '        outcome := ''deferred: payment in progress'';' || nl ||
      '      ELSIF late_fee_hold(r.t, r.lease, r.due, p_as_of) IS NOT NULL THEN' || nl ||
      '        outcome := late_fee_hold(r.t, r.lease, r.due, p_as_of);' || nl);
    if src = was then raise exception 'a2_assess_late_fees_at line text not found'; end if;
    execute src;
  end if;
end $$;

-- 4 ─────────────────────────────────────────────────────────────────────────
-- Why this tenant's reminder should come from management instead, or null.
create function public.rent_reminder_hold(p_tenant uuid) returns text language sql stable security definer set search_path to 'public' as $$
  select case when online_payments_paused() then 'online payments are paused'
    when exists (select 1 from payment_problems x where same_home(x.lease_id, x.tenant_id, lease_current_for_tenant(p_tenant), p_tenant)
                   and ((x.category <> 'tenant' and payment_problem_open(x)) or (x.decision = 'platform' and x.pay_by >= a2_today())))
      then 'their online payment was refused' end;
$$;
do $$
declare src text; was text;
begin
  src := replace(pg_get_functiondef('modus_alerts.rent_due(uuid)'::regprocedure), chr(13), ''); was := src;
  if position('rent_reminder_hold' in src) = 0 then
    src := replace(src, 'd=public.a2_pay_rent_internal(tid);', 'if public.rent_reminder_hold(tid) is not null then return false; end if;' || chr(10) || '  d=public.a2_pay_rent_internal(tid);');
    if src = was then raise exception 'modus_alerts.rent_due differs from the reviewed version'; end if;
    execute src;
  end if;
end $$;

revoke all on function public.is_platform_payment_code(text), public.same_home(uuid, uuid, uuid, uuid), public.payment_problem_settled(payment_problems),
  public.payment_problem_open(payment_problems), public.payment_slot_problem(), public.payment_failed_problem(), public.late_fee_hold(uuid, uuid, date, date),
  public.rent_reminder_hold(uuid), public.record_payment_problem(text, uuid, bigint, text, text, text, timestamptz),
  public.money_items_to_review(), public.review_payment_problem(uuid, text, date, text), public.payment_problem_history() from public, anon, authenticated;
grant execute on function public.record_payment_problem(text, uuid, bigint, text, text, text, timestamptz), public.rent_reminder_hold(uuid) to service_role;
grant execute on function public.money_items_to_review() to authenticated, service_role;
grant execute on function public.review_payment_problem(uuid, text, date, text), public.payment_problem_history() to authenticated;
commit;
notify pgrst, 'reload schema';
