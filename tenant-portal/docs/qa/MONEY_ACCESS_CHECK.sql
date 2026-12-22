-- READ-ONLY: who can write the tables that decide what a tenant owes. Run in the Supabase SQL editor; nothing is written.
-- These rules live only in production (they are not in the repo), so this is the only way to see them.
-- 1. Row-level security must be ON for every row (rls_on = true).
-- 2. Look at every policy whose cmd is INSERT, UPDATE, DELETE or ALL (send the rows back if unsure):
--    on payments, recurring_charges and leases/lease_tenants, each one should require the landlord
--    (is_landlord(), or a profiles role = 'landlord' check). A policy that lets a tenant write their own rows
--    (e.g. tenant_id in (my tenants)) on payments would let them record a "paid" rent they never paid.
-- 3. payments_safety_net = true once STAGED_20261223000000_payments_landlord_only_writes is applied.
select c.relname as table_name, c.relrowsecurity as rls_on,
       p.polname as policy, case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE'
         when 'd' then 'DELETE' when '*' then 'ALL' end as cmd,
       array(select rolname from pg_roles where oid = any(p.polroles)) as roles,
       pg_get_expr(p.polqual, p.polrelid) as using_expr, pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
  from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  left join pg_policy p on p.polrelid = c.oid
 where c.relname in ('payments', 'recurring_charges', 'tenant_charges', 'leases', 'lease_tenants', 'tenants', 'tenant_payment_methods')
 order by 1, 4, 3;

select exists (select 1 from pg_trigger where tgname = 'payments_landlord_only_writes' and tgrelid = 'public.payments'::regclass) as payments_safety_net;
