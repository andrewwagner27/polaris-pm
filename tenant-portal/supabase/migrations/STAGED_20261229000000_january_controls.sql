-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261229000000_january_controls.sql
-- Owner controls for the first rent cycle. No payment, charge, fee, balance or transfer is created or changed by any of it.
--   1. money_items_to_review(): what still needs a person (returned, failed, slow or mismatched payments, an owner share
--      not reversed, rent with no late fee). Worked out from the records each time, so an item stays until it is dealt
--      with, whether or not an e-mail was read.
--   2. rent_position(): the ten daily figures for one month's rent. Read-only.
--   3. money_check_results: the last comparison with Stripe, so the Money page shows what the morning e-mail said.
--   4. online_payments_pause: the owner can stop NEW online payments. Payments already sent, their updates from Stripe,
--      status checks and the morning checks carry on.
--   5. A rental credit issued to someone on a lease now belongs to the lease, like the rent it lowers. Before, it was
--      kept on the person and the home was still asked for the full rent. Only credits issued from now on; there are no
--      others to correct.
--   6. A return that is undone (a dispute decided in Modus's favor, money back from the bank): undo_payment_return() puts the
--      payment back, so the tenant is no longer asked for rent they paid. The books keep both the return and its reversal.
--   7. The Stripe history can note that a payment cleared for a different amount than Modus expected.
-- Apply after STAGED_20261228000000.
begin;
set local lock_timeout = '5s';
do $$ begin
  if to_regprocedure('public.rent_without_late_fee(date)') is null then raise exception 'apply STAGED_20261228000000_morning_checks first'; end if;
  if to_regprocedure('public.begin_payment_submission(uuid,uuid,uuid,bigint,text,text,text)') is null then raise exception 'apply STAGED_20261224000000_payment_submissions first'; end if;
end $$;

do $$ declare d text := pg_get_functiondef('public.a3_issue_rental_credit(uuid,bigint,text,date)'::regprocedure); begin
  if md5(replace(d, chr(13), '')) <> '246d1b0c6c5bee04a33f6f3ebc6a6d72' then raise exception 'a3_issue_rental_credit differs from the reviewed version; stop and compare before applying'; end if;
  d := replace(replace(d, chr(13), ''), '  INSERT INTO tenant_charges (tenant_id,', $new$  IF lease_current_for_tenant(p_tenant) IS NOT NULL THEN
    -- Dated the day it starts, so it can't lower anything before that.
    INSERT INTO tenant_charges (lease_id, unit_id, property_id, category, amount_cents, charge_date, due_date, source, memo, applies_from)
    VALUES (lease_current_for_tenant(p_tenant), v_unit, v_prop, 'Rent', -p_amount_cents, v_from, v_from, 'rental_credit', btrim(p_reason), v_from)
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;
  INSERT INTO tenant_charges (tenant_id,$new$);
  if d not like '%lease_current_for_tenant%' then raise exception 'a3_issue_rental_credit was not changed'; end if;
  execute d;
end $$;

-- 6 ─────────────────────────────────────────────────────────────────────────
-- Kept by the rollback, with a3_return_guard, so both may be here already when this is applied again.
create table if not exists public.payment_returns_undone (
  stripe_dispute_id text primary key, payment_id uuid not null references public.payments(id) on delete restrict,
  original jsonb,                         -- the return as it was recorded; null when the win arrived first
  owner_returned_cents bigint not null default 0,   -- the owner's share already taken back, which is theirs again
  undone_at timestamptz not null, created_at timestamptz not null default now()
);
alter table public.payment_returns_undone enable row level security;
revoke all on public.payment_returns_undone from public, anon, authenticated;
grant select on public.payment_returns_undone to authenticated, service_role;
drop policy if exists payment_returns_undone_owner on public.payment_returns_undone;
create policy payment_returns_undone_owner on public.payment_returns_undone for select to authenticated using (is_landlord());

do $$ declare g text := replace(pg_get_functiondef('public.a3_return_guard()'::regprocedure), chr(13), ''); b text := replace(pg_get_functiondef('public.a3_book_txn_guard()'::regprocedure), chr(13), ''); begin
  if position('payment_returns_undone' in g) = 0 and md5(g) <> 'e2f6132318d2ed049f479d1096e04126' then raise exception 'a3_return_guard differs from the reviewed version; stop and compare before applying'; end if;
  if md5(b) <> 'ee7dc5f9247f1853bc66533210405a9b' then raise exception 'a3_book_txn_guard differs from the reviewed version; stop and compare before applying'; end if;
  -- Only undo_payment_return() sets modus.undo_return, inside its own transaction.
  if position('payment_returns_undone' in g) = 0 then execute replace(g, E'BEGIN\n', E'BEGIN\n  IF TG_OP = ''DELETE'' AND current_setting(''modus.undo_return'', true) = ''yes'' THEN RETURN OLD; END IF;\n'
    || E'  IF TG_OP = ''INSERT'' AND EXISTS (SELECT 1 FROM payment_returns_undone u WHERE u.stripe_dispute_id = NEW.stripe_dispute_id) THEN RETURN NULL; END IF;   -- an old message about a return already undone\n'); end if;
  execute replace(b, E'BEGIN\n', E'BEGIN\n  IF TG_OP = ''UPDATE'' AND current_setting(''modus.undo_return'', true) = ''yes'' THEN RETURN NEW; END IF;\n');
end $$;

create function public.undo_payment_return(p_payment uuid, p_dispute text, p_at timestamptz) returns text
language plpgsql security definer set search_path to 'public' as $$
declare r payment_returns; e journal_entries; back bigint;
begin
  if not a2_is_service() then raise exception 'not authorized' using errcode = '42501'; end if;
  perform 1 from payments where id = p_payment for update;
  if not found then raise exception 'unknown payment'; end if;
  if exists (select 1 from payment_returns_undone where stripe_dispute_id = p_dispute) then return 'already'; end if;
  select * into r from payment_returns where payment_id = p_payment and stripe_dispute_id = p_dispute;
  select coalesce((select sum(case when x.kind = 'transfer_reversal' then x.amount_cents else -x.amount_cents end) from stripe_fee_events x where x.payment_id = p_payment and x.kind in ('transfer_reversal', 'application_fee_refund')), 0)
       + coalesce((select sum(b.amount_cents) from book_transactions b where b.payment_return_id = r.id and b.voided_at is null), 0) into back;
  insert into payment_returns_undone (stripe_dispute_id, payment_id, original, owner_returned_cents, undone_at)
    values (p_dispute, p_payment, case when r.id is not null then to_jsonb(r) end, greatest(back, 0), p_at);
  if r.id is null then return 'noted'; end if;
  e := a1_active_entry('payment_return', r.id);
  if e.id is not null then perform a1_reverse_entry(e.id, 'Reversal: the bank gave this payment back'); end if;
  perform set_config('modus.undo_return', 'yes', true);
  update book_transactions set payment_return_id = null where payment_return_id = r.id and voided_at is null;
  delete from payment_returns where id = r.id;
  perform set_config('modus.undo_return', '', true);
  update payments set status = 'paid' where id = p_payment and lower(status) = 'returned';
  return 'undone';
end $$;
revoke all on function public.undo_payment_return(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.undo_payment_return(uuid, text, timestamptz) to service_role;

-- 7 ─────────────────────────────────────────────────────────────────────────
alter table public.stripe_fee_events drop constraint stripe_fee_events_kind_check;
alter table public.stripe_fee_events add constraint stripe_fee_events_kind_check check (kind in ('refund_balance_transaction', 'transfer_reversal',
  'application_fee_refund', 'refund_failed', 'refund_rejected', 'dispute_fee', 'return_rejected', 'amount_differs'));

-- 3 and 4: one row each. Pages read them through the functions below.
create table public.money_check_results (
  singleton boolean primary key default true check (singleton),
  checked_at timestamptz not null default now(), ok boolean not null, lines jsonb not null default '[]'
);
create table public.online_payments_pause (
  id bigint generated always as identity primary key,
  paused boolean not null, reason text not null, changed_at timestamptz not null default now(), changed_by uuid default auth.uid()
);
alter table public.money_check_results enable row level security;
alter table public.online_payments_pause enable row level security;
revoke all on public.money_check_results, public.online_payments_pause from public, anon, authenticated;
grant select, insert, update on public.money_check_results to service_role;
grant select on public.online_payments_pause to service_role;

create function public.online_payments_paused() returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select p.paused from online_payments_pause p order by p.id desc limit 1), false);
$$;
create function public.online_payments_status() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_landlord() then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((select jsonb_build_object('paused', p.paused, 'reason', p.reason, 'changed_at', p.changed_at) from online_payments_pause p order by p.id desc limit 1), '{"paused": false}');
end $$;
create function public.set_online_payments_paused(p_paused boolean, p_reason text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not is_landlord() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_paused is null or length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Please give a short reason.'; end if;
  insert into online_payments_pause (paused, reason, changed_by) values (p_paused, left(btrim(p_reason), 300), auth.uid());
  return online_payments_status();
end $$;

-- A new payment is refused while paused. A submission seen before still gets its answer, and one already holding the
-- home's slot is still settled with Stripe, so nothing in progress is lost.
alter function public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text) rename to begin_payment_submission_unpaused;
revoke all on function public.begin_payment_submission_unpaused(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated, service_role;
create function public.begin_payment_submission(p_tenant uuid, p_lease uuid, p_submission uuid, p_amount bigint,
  p_method text, p_customer text, p_context text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if online_payments_paused()
     and not exists (select 1 from payment_idempotency_tokens t where t.submission_id = p_submission or p_submission = any (t.prior_submissions))
     and not exists (select 1 from payment_idempotency_tokens t where t.status = 'pending' and (t.lease_id = p_lease or t.tenant_id = p_tenant)) then
    return jsonb_build_object('outcome', 'paused');
  end if;
  return begin_payment_submission_unpaused(p_tenant, p_lease, p_submission, p_amount, p_method, p_customer, p_context);
end $$;
revoke all on function public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text) to service_role;

-- Pages opened before payment references existed, and autopay, take their slot here. No row = "could not secure a slot".
alter function public.acquire_payment_token(uuid, text, uuid) rename to acquire_payment_token_unpaused;
revoke all on function public.acquire_payment_token_unpaused(uuid, text, uuid) from public, anon, authenticated, service_role;
create function public.acquire_payment_token(p_tenant uuid, p_context text, p_lease_id uuid default null)
returns table(token text, context text, is_new boolean)
language plpgsql security definer set search_path to 'public' as $$
begin
  if online_payments_paused() then return; end if;
  return query select a.token, a.context, a.is_new from acquire_payment_token_unpaused(p_tenant, p_context, p_lease_id) a;
end $$;
revoke all on function public.acquire_payment_token(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.acquire_payment_token(uuid, text, uuid) to service_role;

-- What a home still owes today, for deciding whether a failed or returned payment has been dealt with.
create function public.home_owes_cents(p_tenant uuid, p_lease uuid) returns bigint language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(o.open_cents), 0)::bigint from a2_open_charges_internal(a2_today(), null) o
   where o.open_cents > 0 and case when p_lease is not null then o.lease_id = p_lease or o.tenant_id in (select lt.tenant_id from lease_tenants lt where lt.lease_id = p_lease) else o.tenant_id = p_tenant end;
$$;
revoke all on function public.home_owes_cents(uuid, uuid) from public, anon, authenticated;

create function public.money_items_to_review()
returns table(item text, unit_number text, property_name text, tenant_name text, payment_id uuid, stripe_payment_intent_id text,
              amount_cents bigint, owner_share_cents bigint, fee_cents bigint, since timestamptz, reason text)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
  with pay as (
    select p.*, u.unit_number un, pr.name prop, t.name tn, a3_payment_arrangement(p) arr,
           coalesce(p.stripe_application_fee_cents, p.platform_fee_cents, 0)::bigint fee
      from payments p left join tenants t on t.id = p.tenant_id
      left join units u on u.id = coalesce(p.unit_id, t.unit_id) left join properties pr on pr.id = u.property_id
     where p.stripe_payment_intent_id is not null and p.voided_at is null),
  back as (   -- payments the bank took back after they had cleared, with what has been recovered from the owner so far
    select y.*, r.kind rkind, r.reason rreason, r.created_at rat, r.amount_cents ramt,
           r.amount_cents - y.fee
             - coalesce((select sum(e.amount_cents) from stripe_fee_events e where e.payment_id = y.id and e.kind = 'transfer_reversal'), 0)
             + coalesce((select sum(e.amount_cents) from stripe_fee_events e where e.payment_id = y.id and e.kind = 'application_fee_refund'), 0)
             - coalesce((select sum(b.amount_cents) from book_transactions b where b.payment_return_id = r.id and b.voided_at is null), 0) as owner_has
      from payment_returns r join pay y on y.id = r.payment_id)
  -- The owner still holds a share of money the bank took back (never reversed automatically).
  select 'owner_share', b.un::text, b.prop::text, b.tn::text, b.id, b.stripe_payment_intent_id::text, b.ramt::bigint, b.owner_has::bigint, b.fee, b.rat, b.rreason::text
    from back b where b.arr in ('destination', 'unconfirmed') and b.owner_has <> 0
  union all   -- the rent that payment covered is owed again
  select case when b.rkind = 'dispute' then 'disputed' else 'returned' end, b.un::text, b.prop::text, b.tn::text, b.id, b.stripe_payment_intent_id::text, b.ramt::bigint,
         (b.ramt - b.fee)::bigint, b.fee, b.rat, b.rreason::text
    from back b where home_owes_cents(b.tenant_id, b.lease_id) > 0
     -- Paid again since: what the home owes now is something newer.
     and (select coalesce(sum(n.amount_cents), 0) from payments n where n.created_at > b.rat and lower(n.status) in ('pending', 'paid') and n.voided_at is null
            and (n.tenant_id = b.tenant_id or (b.lease_id is not null and n.lease_id = b.lease_id))) < b.ramt
  union all   -- a payment that never cleared, while the home still owes and nothing newer is on its way
  select 'failed', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, 0::bigint, 0::bigint, y.created_at, y.failure_reason::text
    from pay y where lower(y.status) = 'failed' and home_owes_cents(y.tenant_id, y.lease_id) > 0
     and not exists (select 1 from payments n where n.created_at > y.created_at and lower(n.status) in ('pending', 'paid', 'failed') and n.voided_at is null
                       and (n.tenant_id = y.tenant_id or (y.lease_id is not null and n.lease_id = y.lease_id)))
  union all   -- longer than a bank payment should take, even over a holiday weekend
  select 'slow', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, (y.amount_cents - y.fee)::bigint, y.fee, y.created_at, null::text
    from pay y where lower(y.status) = 'pending' and y.created_at < now() - interval '8 days'
  union all   -- the fee, or what was sent on, isn't what this payment should have produced
  select 'split', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, (y.stripe_transfer_cents - y.fee)::bigint, y.fee, y.paid_at, null::text
    from pay y where lower(y.status) = 'paid' and y.owner_stripe_account is not null
     and (abs(y.fee - round(y.amount_cents * 0.05)) > 1 or (y.stripe_transfer_cents is not null and y.stripe_transfer_cents <> y.amount_cents))
  union all   -- cleared, but Modus has no record of the owner's transfer
  select 'no_transfer', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, (y.amount_cents - y.fee)::bigint, y.fee, y.paid_at, null::text
    from pay y where lower(y.status) = 'paid' and y.owner_stripe_account is not null and y.stripe_transfer_id is null and y.paid_at < now() - interval '1 hour'
  union all   -- Stripe reported a return Modus could not record
  select 'return_rejected', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, e.amount_cents::bigint, 0::bigint, y.fee, e.occurred_at, e.detail::text
    from stripe_fee_events e join pay y on y.id = e.payment_id where e.kind = 'return_rejected' and not exists (select 1 from payment_returns r where r.payment_id = y.id)
  union all   -- the bank gave a returned payment back. Shown for 60 days: someone may have paid twice, or the owner may be owed their share
  select 'return_undone', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, w.owner_returned_cents, y.fee, w.undone_at, null::text
    from payment_returns_undone w join pay y on y.id = w.payment_id where w.original is not null and w.undone_at > now() - interval '60 days'
  union all   -- cleared for a different amount than Modus asked for. Modus now shows what Stripe collected
  select 'amount_differs', y.un::text, y.prop::text, y.tn::text, y.id, y.stripe_payment_intent_id::text, y.amount_cents::bigint, 0::bigint, y.fee, e.occurred_at, e.detail::text
    from stripe_fee_events e join pay y on y.id = e.payment_id where e.kind = 'amount_differs' and e.occurred_at > now() - interval '60 days'
  union all   -- rent that became unpaid after this month's late-fee check. The owner decides; nothing is charged by itself.
  select 'late_fee', w.unit_number, null::text, w.tenant_name, null::uuid, null::text, w.open_cents, 0::bigint, 0::bigint, w.rent_due_date::timestamp at time zone 'America/New_York', null::text
    from rent_without_late_fee() w
  union all   -- money the books could not post
  select 'books', null::text, null::text, null::text, null::uuid, null::text, count(*)::bigint, 0::bigint, 0::bigint, min(x.first_seen), string_agg(distinct x.code, ', ')
    from posting_exceptions x where x.resolved_at is null and x.severity = 'error' having count(*) > 0
  order by 10;
end $$;

-- The ten questions for one month ('2027-01'). Online payments count from 14 days before the 1st, because rent can be paid early.
create function public.rent_position(p_month text default null) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare m text := coalesce(p_month, to_char(a2_today(), 'YYYY-MM')); d0 date; a timestamptz; b timestamptz; r jsonb;
begin
  if not (is_landlord() or a2_is_service()) then raise exception 'not authorized' using errcode = '42501'; end if;
  if m !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'a month looks like 2027-01'; end if;
  d0 := (m || '-01')::date; a := (d0 - 14)::timestamp at time zone 'America/New_York'; b := (d0 + interval '1 month' - interval '14 days') at time zone 'America/New_York';
  with ch as (select c.id, c.unit_id, c.lease_id, c.tenant_id, c.amount_cents, c.amount_cents - coalesce(o.open_cents, 0) applied from tenant_charges c
                 left join a2_open_charges_internal(greatest(a2_today(), (d0 + interval '1 month - 1 day')::date), null) o on o.charge_id = c.id
               where c.period = m and a2_cat(c.category) = 'rent' and c.voided_at is null and c.amount_cents > 0),
  py as (select p.id, p.amount_cents::bigint amt, lower(p.status) st, coalesce(p.stripe_application_fee_cents, p.platform_fee_cents, 0)::bigint fee,
                p.stripe_fee_cents::bigint sfee, p.stripe_transfer_id is not null sent, coalesce(p.unit_id, t.unit_id) uid,
                coalesce((select sum(e.amount_cents) from stripe_fee_events e where e.payment_id = p.id and e.kind = 'transfer_reversal'), 0)::bigint rev,
                coalesce((select sum(f.amount_cents) from payment_refunds f where f.payment_id = p.id and f.reversed_at is null), 0)::bigint refunded
           from payments p left join tenants t on t.id = p.tenant_id
          where p.stripe_payment_intent_id is not null and p.voided_at is null and p.created_at >= a and p.created_at < b),
  t as (select (select coalesce(sum(amount_cents), 0) from ch) owed, (select count(*) from ch) homes, (select coalesce(sum(least(applied, amount_cents)), 0) from ch) covered,
               coalesce(sum(amt), 0) submitted, count(*) payments,
               coalesce(sum(amt) filter (where st = 'pending'), 0) pending, coalesce(sum(amt) filter (where st = 'paid'), 0) settled,
               coalesce(sum(amt) filter (where st = 'failed'), 0) failed, coalesce(sum(amt) filter (where st = 'returned'), 0) + coalesce(sum(refunded), 0) returned,
               coalesce(sum(fee) filter (where st = 'paid'), 0) fee, coalesce(sum(fee) filter (where st = 'pending'), 0) fee_pending,
               coalesce(sum(sfee), 0) stripe_cost, coalesce(sum(amt - fee - rev) filter (where st in ('paid', 'returned') and sent), 0) to_owner,
               coalesce(sum(amt - fee) filter (where st = 'pending' or (st = 'paid' and not sent)), 0) owner_waiting from py)
  select jsonb_build_object('month', m, 'as_of', now(), 'homes', homes, 'rent_owed_cents', owed,
    'submitted_online_cents', submitted, 'online_payments', payments, 'pending_cents', pending, 'settled_online_cents', settled,
    'covered_cents', covered, 'unpaid_cents', owed - covered, 'failed_cents', failed, 'returned_cents', returned,
    'fee_earned_cents', fee, 'fee_pending_cents', fee_pending, 'sent_to_owner_cents', to_owner, 'owner_waiting_cents', owner_waiting, 'stripe_cost_cents', stripe_cost,
    'to_review', (select count(*) from money_items_to_review()) + (select count(*) from payment_idempotency_tokens k where k.status = 'pending' and k.created_at < now() - interval '1 hour'),
    'units', (select coalesce(jsonb_agg(x order by lpad(x->>'unit', 6, '0')), '[]') from (
       select jsonb_build_object('unit', u.unit_number, 'owed_cents', sum(ch.amount_cents), 'unpaid_cents', sum(ch.amount_cents - least(ch.applied, ch.amount_cents)),
              'pending_cents', (select coalesce(sum(amt), 0) from py where py.uid = u.id and st = 'pending')) x
         from ch left join tenants tt on tt.id = ch.tenant_id left join units u on u.id = coalesce(ch.unit_id, tt.unit_id) group by u.id, u.unit_number) q)) into r from t;
  return r;
end $$;

create function public.money_check_latest() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not is_landlord() then raise exception 'not authorized' using errcode = '42501'; end if;
  return (select jsonb_build_object('checked_at', c.checked_at, 'ok', c.ok, 'lines', c.lines) from money_check_results c);
end $$;

do $$ declare f text; begin
  foreach f in array array['online_payments_status()', 'set_online_payments_paused(boolean,text)', 'money_items_to_review()', 'rent_position(text)', 'money_check_latest()'] loop
    execute format('revoke all on function public.%s from public, anon', f); execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop; end $$;
revoke all on function public.online_payments_paused() from public, anon, authenticated;
grant execute on function public.online_payments_paused() to service_role;
commit;
notify pgrst, 'reload schema';
