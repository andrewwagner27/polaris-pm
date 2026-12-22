-- STAGED (NOT APPLIED until the owner approves).
-- Safety net under the payments access rules: only the landlord may add, change or delete a payment from the browser.
-- Supabase gives the signed-in role full table rights, so today the only barrier between a tenant and a made-up
-- "paid" rent row is the payments row-level policy, which lives only in production and is not in this repo. A tenant
-- who could insert one would clear their own balance and skip the late fee.
-- After this, a write made directly by a signed-in user (PostgREST role "authenticated" or "anon") is refused unless
-- that user is the landlord (is_landlord()). Nothing else changes:
--   * Pay Rent, autopay, the Stripe webhook and reconcile-payment use the service role: allowed.
--   * The landlord's Record payment, the Income Statement fix button and refunds: allowed.
--   * Database functions and triggers that write payments run as their owner, not as "authenticated": allowed.
-- Rollback: ROLLBACK_STAGED_20261223000000_payments_landlord_only_writes.sql
begin;
create or replace function public.payments_landlord_only_writes() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_landlord() then
    raise exception 'Only management can record or change payments' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function public.payments_landlord_only_writes() from public, anon;
drop trigger if exists payments_landlord_only_writes on public.payments;
create trigger payments_landlord_only_writes before insert or update or delete on public.payments
  for each row execute function public.payments_landlord_only_writes();
commit;
