-- STAGED (NOT APPLIED until the owner approves).
-- Saved bank accounts: a tenant can only switch their own saved banks on or off.
-- Before this, a signed-in tenant could add rows to tenant_payment_methods, or change the Stripe ids on their own rows,
-- straight from the browser. Pay Rent (create-payment-intent) and bank setup (create-setup-intent) trust this list, so
-- a made-up row could point them at a Stripe customer or bank that isn't the tenant's. Stripe ids aren't visible to
-- other tenants, so this was hard to use, but nothing should depend on that.
-- After this, only the server adds a bank (save_verified_tenant_bank, after Stripe has verified it). The Wallet keeps
-- working: it only changes status (remove, make default).
begin;

revoke insert, update, delete, truncate, references, trigger on public.tenant_payment_methods from anon, authenticated;
grant update (status) on public.tenant_payment_methods to authenticated;

-- The statuses the app uses. Anything else is refused.
alter table public.tenant_payment_methods drop constraint if exists tenant_payment_methods_status_check;
alter table public.tenant_payment_methods add constraint tenant_payment_methods_status_check
  check (status in ('active', 'inactive', 'removed'));

commit;
