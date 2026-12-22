-- Rollback of STAGED_20261223000000_payments_landlord_only_writes.sql: removes the safety net, nothing else.
begin;
drop trigger if exists payments_landlord_only_writes on public.payments;
drop function if exists public.payments_landlord_only_writes();
commit;
