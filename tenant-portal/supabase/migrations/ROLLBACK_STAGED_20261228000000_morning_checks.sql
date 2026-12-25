-- Removes the two read-only lists added by STAGED_20261228000000_morning_checks.sql. The morning e-mail copes without them.
begin;
drop function if exists public.rent_without_late_fee(date);
drop function if exists public.texts_not_sent(timestamptz);
commit;
notify pgrst, 'reload schema';
