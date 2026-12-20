-- STAGED (NOT APPLIED until the owner approves).
-- Before late fees run by themselves (api/_lib/lateFees.js, from January 6, 2027):
-- 1. An exemption covers only the tenant it was given to, and that tenant's shared lease. The old check compared a
--    column with itself, so one exemption would have exempted everybody.
-- 2. A late fee no longer puts the tenant on Eviction Watch. The owner decides that.
-- The function is edited in place and refuses to change if it differs from the reviewed version.
begin;
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.a2_assess_late_fees_at(date,boolean)'::regprocedure), E'\r', '');
  n := replace(d, $x$WHERE e.tenant_id = tenant_id$x$, $x$WHERE (e.tenant_id = r.t OR (r.lease IS NOT NULL AND EXISTS (
                 SELECT 1 FROM lease_tenants lx WHERE lx.lease_id = r.lease AND lx.tenant_id = e.tenant_id)))$x$);
  if n = d then raise exception 'a2_assess_late_fees_at differs from the reviewed version (exemptions)'; end if;
  d := n;
  n := regexp_replace(d, '\n\s+-- Flag eviction watch on tenant.*?END IF;(\s+outcome := ''late fee charged'')', '\1');
  if n = d or n like '%eviction%' then raise exception 'a2_assess_late_fees_at differs from the reviewed version (eviction watch)'; end if;
  execute n;
end $$;
commit;
