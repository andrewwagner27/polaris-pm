-- STAGED_20261214200000_manager_lease_files.sql — NOT APPLIED. Requires owner approval.
-- Rollback: ROLLBACK_STAGED_20261214200000_manager_lease_files.sql
--
-- A manager can open the lease files of tenants at their assigned properties (lease-documents/<tenant id>/...).
-- Read only: no upload, replace or delete. Files outside a tenant's folder stay owner-only.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.my_manager_unit_ids()') IS NULL THEN RAISE EXCEPTION 'Manager lease files: my_manager_unit_ids() is missing'; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'manager_read_lease_files') THEN RAISE EXCEPTION 'Manager lease files: already applied'; END IF;
END $$;
CREATE FUNCTION public.is_manager_for_tenant_folder(p_folder text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM tenants t WHERE t.id::text = p_folder AND t.unit_id IN (SELECT my_manager_unit_ids()));
$$;
REVOKE ALL ON FUNCTION public.is_manager_for_tenant_folder(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_manager_for_tenant_folder(text) TO authenticated;
CREATE POLICY manager_read_lease_files ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'lease-documents' AND public.is_manager_for_tenant_folder((storage.foldername(name))[1]));
COMMIT;
