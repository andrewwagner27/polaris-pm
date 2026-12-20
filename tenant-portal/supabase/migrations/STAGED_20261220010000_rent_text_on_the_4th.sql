-- STAGED (NOT APPLIED until the owner approves).
-- Rent reminder texts go out once, 3 days after rent was due (the 4th), to tenants who still owe it. Nothing is sent
-- before rent is due or on the due date (owner decision 2026-12-20).
-- Edited in place; refuses to run if the live function differs from the reviewed version.
begin;
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('modus_alerts.rent_due(uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$(line->>'due_date')::date in (public.a2_today(), public.a2_today()+3)$x$, $x$(line->>'due_date')::date=public.a2_today()-3$x$);
  if n = d then raise exception 'rent_due differs from the reviewed version'; end if;
  execute n;
end $$;
commit;
