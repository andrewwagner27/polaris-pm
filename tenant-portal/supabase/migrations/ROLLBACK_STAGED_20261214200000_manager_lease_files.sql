-- Undoes STAGED_20261214200000_manager_lease_files.sql: lease files are owner- and tenant-only again.
BEGIN;
DROP POLICY IF EXISTS manager_read_lease_files ON storage.objects;
DROP FUNCTION IF EXISTS public.is_manager_for_tenant_folder(text);
COMMIT;
