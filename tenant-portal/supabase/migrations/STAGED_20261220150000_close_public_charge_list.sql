-- STAGED (NOT APPLIED until the owner approves).
-- Found 2026-12-20: a2_open_charges_internal could be called without signing in and listed every open charge.
-- Migration 20261201000000 re-created it without revoking Postgres's default grant to everyone.
-- Only the server and other database functions may call it now. Six more functions that only make sense for a
-- signed-in user are closed to signed-out visitors. Signed-in use is unchanged (message and ticket triggers use
-- resolve_owner_id_by_email and is_manager_for_tenant). Functions used by access rules are left alone.
begin;
revoke execute on function public.a2_open_charges_internal(date, uuid) from public, anon, authenticated;
grant execute on function public.a2_open_charges_internal(date, uuid) to service_role;
do $$
declare f text;
begin
  foreach f in array array['public.resolve_owner_id_by_email(text)', 'public.is_manager_for_tenant(uuid,uuid)',
    'public.revoke_manager_role(uuid)', 'public.a2_aging(date,text,uuid)', 'public.a2_tenant_balances(date,text,uuid)',
    'public.a2_lease_balances(date,text,uuid)'] loop
    execute format('revoke execute on function %s from public, anon', f::regprocedure);
    execute format('grant execute on function %s to authenticated, service_role', f::regprocedure);
  end loop;
  if has_function_privilege('anon', 'public.a2_open_charges_internal(date,uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.a2_open_charges_internal(date,uuid)', 'execute')
    or has_function_privilege('anon', 'public.resolve_owner_id_by_email(text)', 'execute')
    or not has_function_privilege('authenticated', 'public.resolve_owner_id_by_email(text)', 'execute')
    or not has_function_privilege('authenticated', 'public.is_manager_for_tenant(uuid,uuid)', 'execute') then
    raise exception 'function access is not as intended';
  end if;
end $$;
commit;
