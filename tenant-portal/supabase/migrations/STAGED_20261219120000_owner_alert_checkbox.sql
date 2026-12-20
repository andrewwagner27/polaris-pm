-- STAGED (NOT APPLIED until the owner approves).
-- The owner's alert checkbox in Settings could never save: the API role loads "safeupdate", which refuses an UPDATE
-- without a WHERE clause, and modus_alert_preferences had one. Only that clause changes.
-- Edited in place; refuses to run if the live function differs from the reviewed version.
begin;
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.modus_alert_preferences(text)'::regprocedure), E'\r', '');
  n := replace(d, $x$then clock_timestamp() end returning * into cfg;$x$, $x$then clock_timestamp() end where owner_id=cfg.owner_id returning * into cfg;$x$);
  if n = d then raise exception 'modus_alert_preferences differs from the reviewed version'; end if;
  execute n;
end $$;
commit;
