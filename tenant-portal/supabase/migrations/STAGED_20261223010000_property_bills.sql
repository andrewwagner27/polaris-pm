-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261223010000_property_bills.sql
-- Insurance and property tax for each property: what is owed, when, and to whom; reminders before it is due; and one
-- step to record a payment in the books.
--   * property_bills: one row per policy or tax bill, with its next due date and how often it repeats.
--   * property_bill_mark_paid(): records the payment as an expense (Insurance -> 5200, Property Taxes -> 5300, through
--     the existing expense posting) and moves the bill to its next due date, in one transaction. The same due date
--     can't be paid twice.
--   * property_bill_reminders: which reminder e-mails went out, so each one is sent once.
-- Landlord only. Tenants and managers can't see any of it. Nothing existing is changed; new tables and functions only.
-- Paying the bill itself still happens on the insurer's or county's own site (pay_url).
begin;

do $$ begin
  if to_regclass('public.property_bills') is not null then raise exception 'property_bills already exists'; end if;
  if to_regclass('public.expenses') is null or to_regclass('public.properties') is null then
    raise exception 'expenses and properties are required';
  end if;
  if to_regprocedure('public.is_landlord()') is null then raise exception 'is_landlord() is required'; end if;
end $$;

create table public.property_bills (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  kind           text not null check (kind in ('insurance', 'property_tax')),
  name           text not null check (length(btrim(name)) between 1 and 120),
  provider       text check (provider is null or length(provider) <= 120),
  reference      text check (reference is null or length(reference) <= 120),
  amount_cents   bigint check (amount_cents is null or amount_cents > 0),
  next_due       date not null,
  frequency      text not null default 'annual' check (frequency in ('once', 'monthly', 'quarterly', 'semiannual', 'annual')),
  coverage_ends  date,
  pay_url        text check (pay_url is null or (pay_url ~ '^https://[^\s]+$' and length(pay_url) <= 500)),
  notes          text check (notes is null or length(notes) <= 2000),
  archived_at    timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index property_bills_due_idx on public.property_bills (next_due) where archived_at is null;

create table public.property_bill_payments (
  id            uuid primary key default gen_random_uuid(),
  bill_id       uuid not null references public.property_bills(id) on delete cascade,
  due_date      date not null,
  paid_on       date not null,
  amount_cents  bigint not null check (amount_cents > 0),
  expense_id    uuid,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (bill_id, due_date)
);

create table public.property_bill_reminders (
  bill_id   uuid not null references public.property_bills(id) on delete cascade,
  due_date  date not null,
  stage     text not null check (stage in ('due_30', 'due_7', 'overdue', 'coverage_30', 'coverage_7')),
  sent_at   timestamptz not null default now(),
  primary key (bill_id, due_date, stage)
);

alter table public.property_bills          enable row level security;
alter table public.property_bill_payments  enable row level security;
alter table public.property_bill_reminders enable row level security;
revoke all on public.property_bills, public.property_bill_payments, public.property_bill_reminders from public, anon, authenticated;
grant select, insert, update on public.property_bills to authenticated;
grant select on public.property_bill_payments to authenticated;
grant all on public.property_bills, public.property_bill_payments, public.property_bill_reminders to service_role;
create policy property_bills_landlord on public.property_bills for all to authenticated
  using (public.is_landlord()) with check (public.is_landlord());
create policy property_bill_payments_landlord on public.property_bill_payments for select to authenticated
  using (public.is_landlord());

create function public.property_bills_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger property_bills_touch before update on public.property_bills
  for each row execute function public.property_bills_touch();

-- The due date after d for a bill that repeats every `frequency` (null for a one-time bill).
create function public.property_bill_next_due(d date, frequency text) returns date
language sql immutable as $$
  select case frequency
    when 'monthly'    then (d + interval '1 month')::date
    when 'quarterly'  then (d + interval '3 months')::date
    when 'semiannual' then (d + interval '6 months')::date
    when 'annual'     then (d + interval '1 year')::date
    else null end $$;

-- Record that the bill due on its current next_due was paid: an expense in the books, a payment row, and the bill
-- moved to its next due date (a one-time bill is archived). Landlord only.
create function public.property_bill_mark_paid(p_bill uuid, p_paid_on date, p_amount_cents bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b public.property_bills; v_expense uuid; v_next date;
begin
  if not public.is_landlord() then raise exception 'Only management can record bill payments' using errcode = '42501'; end if;
  if p_paid_on is null then raise exception 'Enter the date it was paid'; end if;
  if p_paid_on > (now() at time zone 'America/New_York')::date then raise exception 'The paid date is in the future'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > 100000000 then raise exception 'Enter the amount paid'; end if;
  select * into b from public.property_bills where id = p_bill for update;
  if not found or b.archived_at is not null then raise exception 'Bill not found'; end if;
  if exists (select 1 from public.property_bill_payments where bill_id = b.id and due_date = b.next_due) then
    raise exception 'This bill is already marked paid for %', to_char(b.next_due, 'Mon DD, YYYY');
  end if;
  insert into public.expenses (property_id, category, description, vendor_name, amount, date, paid_at)
  values (b.property_id, case b.kind when 'insurance' then 'Insurance' else 'Property Taxes' end,
          left(b.name || coalesce(' (' || b.reference || ')', '') || ' due ' || to_char(b.next_due, 'Mon DD, YYYY'), 500),
          b.provider, round(p_amount_cents / 100.0, 2), p_paid_on, p_paid_on)
  returning id into v_expense;
  insert into public.property_bill_payments (bill_id, due_date, paid_on, amount_cents, expense_id)
  values (b.id, b.next_due, p_paid_on, p_amount_cents, v_expense);
  v_next := public.property_bill_next_due(b.next_due, b.frequency);
  if v_next is null then
    update public.property_bills set archived_at = now() where id = b.id;
  else
    update public.property_bills set next_due = v_next where id = b.id;
  end if;
  return jsonb_build_object('expense_id', v_expense, 'paid_due', b.next_due, 'next_due', v_next);
end $$;
revoke all on function public.property_bill_mark_paid(uuid, date, bigint) from public, anon;
grant execute on function public.property_bill_mark_paid(uuid, date, bigint) to authenticated, service_role;
commit;
