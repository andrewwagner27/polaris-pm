-- STAGED_20261208000000_lease_shared_maintenance.sql  — NOT APPLIED. Requires owner approval.
--
-- Problem (reproduced on a real Postgres + PostgREST stack, tests/db/shared-maintenance.e2e.mjs):
--   Maintenance requests are visible only to the co-tenant who filed them. On a shared lease (Clifton Manor
--   Unit 12) Tenant B cannot see the leak Tenant A reported, cannot read management's replies on it and cannot
--   add to it. Every policy that gates a tenant's access to a request goes through
--   wp1_tenant_owns_request(request_id) ("the caller's own tenant record filed it"), and the request rows
--   themselves are readable only by the filer.
--
-- Change (smallest; no table, column or data changes):
--   1. wp1_my_lease_tenant_ids(): the caller's own tenant ids PLUS the tenant ids of every current member of a
--      current lease the caller is a current member of. "Current" = lease not ended (end_date NULL or >= today)
--      and tenant record not archived. A former tenant (archived, or on an ended lease only) gets just their own
--      ids, so they keep their own history and see nothing of the next tenancy.
--   2. wp1_tenant_owns_request(p) now means "the request was filed by me or by a current lease-mate". It gates:
--        maintenance_comments  tenant read (visible_to_tenant = true only) and tenant insert
--        storage maintenance-photos  tenant read and upload
--      Internal comments (visible_to_tenant = false) stay landlord-only: the policies are unchanged.
--   3. One new permissive SELECT policy on maintenance_requests for lease-mates' requests. INSERT/UPDATE are
--      unchanged: a tenant still files requests only as themselves, and only the filer can edit their request.
--      Column privileges (20261117: no vendor token/PIN/contact) apply to the new policy as well.
--
-- Not changed: messages stay private per tenant (no shared-conversation model exists; see the QA report),
-- lease documents, payments, bank accounts, profiles.
--
-- Rollback: ROLLBACK_STAGED_20261208000000_lease_shared_maintenance.sql (restores the verbatim wp1 definition).
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.wp1_tenant_owns_request(text)') IS NULL THEN
    RAISE EXCEPTION 'wp1_tenant_owns_request(text) is required (20261108120000_wp1)';
  END IF;
  IF to_regclass('public.lease_tenants') IS NULL THEN
    RAISE EXCEPTION 'lease_tenants is required (20261201000000_lease_financial_boundary)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'maintenance_requests'
               AND policyname = 'lease_members_read_requests') THEN
    RAISE EXCEPTION 'STAGED_20261208000000 has already been applied';
  END IF;
END $$;

CREATE FUNCTION public.wp1_my_lease_tenant_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id FROM tenants t WHERE t.user_id = auth.uid()
  UNION
  SELECT mate.tenant_id
    FROM tenants me
    JOIN lease_tenants mine ON mine.tenant_id = me.id
    JOIN leases l           ON l.id = mine.lease_id
    JOIN lease_tenants mate ON mate.lease_id = l.id
    JOIN tenants mt         ON mt.id = mate.tenant_id
   WHERE me.user_id = auth.uid()
     AND coalesce(me.archived, false) = false
     AND coalesce(mt.archived, false) = false
     AND (l.end_date IS NULL OR l.end_date >= CURRENT_DATE);
$$;
REVOKE EXECUTE ON FUNCTION public.wp1_my_lease_tenant_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wp1_my_lease_tenant_ids() TO authenticated;

CREATE OR REPLACE FUNCTION public.wp1_tenant_owns_request(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r
                 WHERE r.id::text = p AND r.tenant_id IN (SELECT public.wp1_my_lease_tenant_ids()));
$$;

CREATE POLICY lease_members_read_requests ON public.maintenance_requests FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_lease_tenant_ids()));

COMMIT;
