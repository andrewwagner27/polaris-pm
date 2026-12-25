-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261224000000_payment_submissions.sql
-- Release 1, payment integrity (F-01, F-02). One confirmed payment can make at most one bank debit.
--   1. payment_idempotency_tokens remembers the payment it stands for: the reference made when the tenant opened the
--      confirmation window, the amount and bank, when it was sent to Stripe, and how it was settled.
--   2. acquire_payment_token no longer frees a slot because 48 hours passed. A slot whose outcome is unknown stays
--      closed until Stripe's records (or the owner) settle it. It also treats the same amount from the same person and
--      bank within 10 minutes as the same payment, which protects pages that were open before this release.
--   3. begin_payment_submission / payment_submission_state: the service-only functions the payment endpoint uses.
--   4. my_unconfirmed_payment (tenant) and payment_submissions_to_review (owner): read-only views of open slots.
-- Only adds columns, functions and one index. No payment, charge, balance, fee or route is read differently or changed.
-- Safe with the payment endpoint that is live today: apply this first, then the endpoint, then the website.
begin;

do $$ begin
  if to_regclass('public.payment_idempotency_tokens') is null then raise exception 'payment_idempotency_tokens is missing'; end if;
  if md5(replace(pg_get_functiondef('public.acquire_payment_token(uuid,text,uuid)'::regprocedure), chr(13), '')) <> 'ad09a1c0de3bfabcc37203b7411a4236' then
    raise exception 'acquire_payment_token differs from the reviewed version; stop and compare before applying';
  end if;
end $$;

alter table public.payment_idempotency_tokens
  add column if not exists submission_id uuid,
  add column if not exists prior_submissions uuid[] not null default '{}',   -- later confirmations of the same unsettled payment
  add column if not exists amount_cents bigint,
  add column if not exists payment_method_id text,
  add column if not exists customer_id text,
  add column if not exists sent_at timestamptz,                              -- set just before Stripe is asked to debit
  add column if not exists stripe_payment_intent_id text,
  add column if not exists resolution text,
  add column if not exists resolution_note text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid;
create unique index if not exists payment_idempotency_tokens_submission on public.payment_idempotency_tokens (submission_id) where submission_id is not null;
comment on column public.payment_idempotency_tokens.expires_at is 'No longer used to free a slot (STAGED_20261224000000).';

create or replace function public.acquire_payment_token(p_tenant uuid, p_context text, p_lease_id uuid default null)
returns table(token text, context text, is_new boolean)
language plpgsql security definer set search_path to 'public' as $$
declare v record;
begin
  -- Nothing is released here: time passing doesn't show that no debit was made.
  if p_context like '%:%:%' and not exists (select 1 from payment_idempotency_tokens t where t.status = 'pending'
       and (t.tenant_id = p_tenant or (p_lease_id is not null and t.lease_id = p_lease_id))) then
    select t.id, t.context into v from payment_idempotency_tokens t
     where t.tenant_id = p_tenant and t.status = 'committed' and t.created_at > now() - interval '10 minutes'
       and split_part(t.context, ':', 2) = split_part(p_context, ':', 2) and split_part(t.context, ':', 3) = split_part(p_context, ':', 3)
     order by t.created_at desc limit 1;
    if found then return query select v.id, v.context, false; return; end if;
  end if;

  if p_lease_id is not null then
    return query
    with ins as (
      insert into payment_idempotency_tokens (tenant_id, lease_id, context) values (p_tenant, p_lease_id, p_context)
      on conflict (lease_id) where (lease_id is not null and status = 'pending') do nothing
      returning id::text as token, p_context as context, true as is_new)
    select ins.token, ins.context, ins.is_new from ins
    union all
    select t.id::text, t.context, false from payment_idempotency_tokens t
     where t.lease_id = p_lease_id and t.status = 'pending' and not exists (select 1 from ins)
    limit 1;
  else
    return query
    with ins as (
      insert into payment_idempotency_tokens (tenant_id, context) values (p_tenant, p_context)
      on conflict (tenant_id) where (status = 'pending') do nothing
      returning id::text as token, p_context as context, true as is_new)
    select ins.token, ins.context, ins.is_new from ins
    union all
    select t.id::text, t.context, false from payment_idempotency_tokens t
     where t.tenant_id = p_tenant and t.status = 'pending' and not exists (select 1 from ins)
    limit 1;
  end if;
end $$;

-- outcome: 'new'    the slot is this submission's
--          'repeat' this submission was seen before; slot holds what happened to it
--          'held'   another submission holds the slot for this person or home
create function public.begin_payment_submission(p_tenant uuid, p_lease uuid, p_submission uuid, p_amount bigint,
  p_method text, p_customer text, p_context text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare s payment_idempotency_tokens%rowtype;
begin
  if p_submission is null or not coalesce(p_amount > 0, false) then raise exception 'a submission needs a reference and an amount'; end if;
  for i in 1..3 loop
    select * into s from payment_idempotency_tokens t where t.submission_id = p_submission or p_submission = any (t.prior_submissions) limit 1;
    if found then
      if s.tenant_id <> p_tenant then raise exception 'this payment reference belongs to someone else'; end if;
      return jsonb_build_object('outcome', 'repeat', 'slot', to_jsonb(s));
    end if;
    insert into payment_idempotency_tokens (tenant_id, lease_id, context, submission_id, amount_cents, payment_method_id, customer_id)
    values (p_tenant, p_lease, p_context, p_submission, p_amount, p_method, p_customer)
    on conflict do nothing returning * into s;
    if found then return jsonb_build_object('outcome', 'new', 'slot', to_jsonb(s)); end if;
    select * into s from payment_idempotency_tokens t
     where t.status = 'pending' and (t.lease_id = p_lease or t.tenant_id = p_tenant) limit 1;
    if found then return jsonb_build_object('outcome', 'held', 'slot', to_jsonb(s)); end if;
  end loop;
  raise exception 'no payment slot';
end $$;

-- What happened to a submission. With p_close, a reference never seen before is closed for good, so a delayed copy of
-- the original request can't make a debit after the tenant was told nothing was charged.
create function public.payment_submission_state(p_tenant uuid, p_submission uuid, p_close boolean default false) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare s payment_idempotency_tokens%rowtype;
begin
  if p_close then
    insert into payment_idempotency_tokens (tenant_id, context, status, submission_id, resolution, resolved_at)
    select p_tenant, 'never-received', 'failed', p_submission, 'never_received', now()
     where not exists (select 1 from payment_idempotency_tokens t where p_submission = any (t.prior_submissions))
    on conflict do nothing;
  end if;
  select * into s from payment_idempotency_tokens t where t.submission_id = p_submission or p_submission = any (t.prior_submissions) limit 1;
  if not found then return null; end if;
  if s.tenant_id <> p_tenant then raise exception 'this payment reference belongs to someone else'; end if;
  return to_jsonb(s);
end $$;

-- For the signed-in tenant: a payment for their home that is still being confirmed. Null when there is none.
create function public.my_unconfirmed_payment(p_tenant uuid default null) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_t uuid := p_tenant; v jsonb;
begin
  if v_t is null then select t.id into v_t from tenants t where t.user_id = auth.uid() order by t.created_at desc nulls last limit 1; end if;
  if v_t is null or not a2_can_see_tenant(v_t) then raise exception 'not authorized for this tenant'; end if;
  select jsonb_build_object('amount_cents', coalesce(t.amount_cents, substring(t.context from '^[^:]+:[^:]+:([0-9]+)')::bigint), 'started_at', t.created_at, 'mine', t.tenant_id = v_t)
    into v from payment_idempotency_tokens t
   where t.status = 'pending' and t.created_at < now() - interval '1 minute'
     and (t.tenant_id = v_t or t.lease_id = lease_current_for_tenant(v_t))
   order by t.created_at limit 1;
  return v;
end $$;

-- For the owner: payments whose outcome Modus doesn't know. The service role passes the owner it is acting for.
create function public.payment_submissions_to_review(p_owner uuid default null)
returns table(token text, tenant_id uuid, tenant_name text, unit_number text, amount_cents bigint, started_at timestamptz, stripe_payment_intent_id text)
language sql stable security definer set search_path to 'public', 'auth' as $$
  select k.id, t.id, t.name, u.unit_number, coalesce(k.amount_cents, substring(k.context from '^[^:]+:[^:]+:([0-9]+)')::bigint), k.created_at, k.stripe_payment_intent_id
    from payment_idempotency_tokens k join tenants t on t.id = k.tenant_id
    left join leases l on l.id = k.lease_id
    join units u on u.id = coalesce(l.unit_id, t.unit_id) join properties p on p.id = u.property_id
    join auth.users o on lower(o.email) = lower(p.owner_email)
    join profiles pr on pr.id = o.id and pr.role = 'landlord'
   where k.status = 'pending' and k.created_at < now() - interval '5 minutes'
     and o.id = case when a2_is_service() and auth.uid() is null then p_owner else auth.uid() end
   order by k.created_at;
$$;

revoke all on function public.acquire_payment_token(uuid, text, uuid), public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text),
  public.payment_submission_state(uuid, uuid, boolean), public.my_unconfirmed_payment(uuid), public.payment_submissions_to_review(uuid) from public, anon, authenticated;
grant execute on function public.acquire_payment_token(uuid, text, uuid), public.begin_payment_submission(uuid, uuid, uuid, bigint, text, text, text),
  public.payment_submission_state(uuid, uuid, boolean), public.my_unconfirmed_payment(uuid), public.payment_submissions_to_review(uuid) to service_role;
grant execute on function public.my_unconfirmed_payment(uuid), public.payment_submissions_to_review(uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
