-- Rollback of STAGED_20261223010000_property_bills.sql. Expenses already recorded through it stay in the books.
begin;
drop function if exists public.property_bill_mark_paid(uuid, date, bigint);
drop function if exists public.property_bill_next_due(date, text);
drop table if exists public.property_bill_reminders;
drop table if exists public.property_bill_payments;
drop table if exists public.property_bills;
drop function if exists public.property_bills_touch();
commit;
