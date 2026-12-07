-- Rollback for STAGED_20261208000000_lease_shared_maintenance.sql: restores the verbatim wp1 definition
-- (20261108120000 §2.1) and removes the lease-mate read policy and helper.
BEGIN;
DROP POLICY IF EXISTS lease_members_read_requests ON public.maintenance_requests;
CREATE OR REPLACE FUNCTION public.wp1_tenant_owns_request(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r JOIN tenants t ON t.id = r.tenant_id
                 WHERE r.id::text = p AND t.user_id = auth.uid());
$$;
DROP FUNCTION IF EXISTS public.wp1_my_lease_tenant_ids();
COMMIT;
