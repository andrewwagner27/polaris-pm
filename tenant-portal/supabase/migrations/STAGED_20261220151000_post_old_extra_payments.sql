-- STAGED (NOT APPLIED until the owner approves).
-- Nine recorded payments from Feb-Nov 2026 (pet rent, water & sewer, electric; $389.77) were never posted to the
-- books because those category names were unknown. They are tenant income like parking or utilities (account 4200).
-- Adds the names and posts the payments that were stuck for this reason. Tenant balances must not change: the
-- migration stops if any does. Edits a1_payment_account in place, like STAGED_20261219230000.
begin;
create temp table before_bal on commit drop as select * from public.a2_tenant_balances(public.a2_today(), null, null);
do $mig$
declare d text; n text; r record; k int := 0;
begin
  d := pg_get_functiondef('public.a1_payment_account(text)'::regprocedure);
  if position('''pet rent''' in d) = 0 then
    n := replace(d, $x$ELSIF c IN ('pet fee', 'parking', 'storage', 'utilities', 'laundry', 'other') THEN code := '4200';$x$,
      $x$ELSIF c IN ('pet fee', 'pet rent', 'parking', 'storage', 'utilities', 'water', 'water & sewer', 'water & trash', 'trash', 'electric', 'laundry', 'other') THEN code := '4200';$x$);
    if n = d then raise exception 'a1_payment_account is not as expected'; end if;
    execute n;
  end if;
  for r in select distinct e.source_id from public.posting_exceptions e
      where e.source_type = 'payment' and e.code = 'unknown_category' and e.resolved_at is null loop
    perform public.a1_sync('payment', r.source_id); k := k + 1;
  end loop;
  if exists (select from public.posting_exceptions where code = 'unknown_category' and resolved_at is null) then
    raise exception 'some payments are still unposted';
  end if;
  raise notice 'posted % payments', k;
end $mig$;
do $$ begin
  if exists ((select * from before_bal except select * from public.a2_tenant_balances(public.a2_today(), null, null))
     union all (select * from public.a2_tenant_balances(public.a2_today(), null, null) except select * from before_bal)) then
    raise exception 'tenant balances changed';
  end if;
end $$;
commit;
