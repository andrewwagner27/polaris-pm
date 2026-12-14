-- STAGED_20261214120000_manager_documents.sql — NOT APPLIED. Requires owner approval.
-- Rollback: ROLLBACK_STAGED_20261214120000_manager_documents.sql
--
-- Documents for property managers, on the existing shared_documents table and lease-documents bucket.
--   * New audience 'management': the owner and the property's manager(s) only. Tenants never match it.
--   * New category 'insurance'.
--   * A manager assigned to a property can list and open its shared documents, upload new ones, and remove the ones
--     they uploaded. Not other properties, not files outside shared_documents (e.g. a tenant's private lease).
--   * Landlord and tenant access is unchanged.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.shared_documents') IS NULL OR to_regprocedure('public.is_manager_for(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Manager documents: shared_documents or is_manager_for() is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname LIKE 'shared_documents_manager%') THEN
    RAISE EXCEPTION 'Manager documents: already applied';
  END IF;
END $$;

-- Swap the three CHECKs by what they cover, whatever they were named.
DO $$
DECLARE c record; n int := 0;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.shared_documents'::regclass AND contype = 'c'
             AND (pg_get_constraintdef(oid) LIKE '%audience%' OR pg_get_constraintdef(oid) LIKE '%category%') LOOP
    EXECUTE format('ALTER TABLE public.shared_documents DROP CONSTRAINT %I', c.conname); n := n + 1;
  END LOOP;
  IF n <> 3 THEN RAISE EXCEPTION 'Manager documents: expected 3 audience/category checks, found %', n; END IF;
END $$;
ALTER TABLE public.shared_documents
  ADD CONSTRAINT shared_documents_audience_check CHECK (audience IN ('property','lease','tenant','management')),
  ADD CONSTRAINT shared_documents_category_check CHECK (category IN ('lease','addendum','renewal','move_in','notice','rules','insurance','other')),
  ADD CONSTRAINT shared_documents_target_check CHECK (
    (audience IN ('property','management') AND property_id IS NOT NULL AND lease_id IS NULL AND tenant_id IS NULL) OR
    (audience = 'lease'  AND lease_id  IS NOT NULL AND property_id IS NULL AND tenant_id IS NULL) OR
    (audience = 'tenant' AND tenant_id IS NOT NULL AND property_id IS NULL AND lease_id  IS NULL));

-- The property a document belongs to. SECURITY DEFINER: the lookup must not depend on what the caller may read.
CREATE FUNCTION public.shared_document_property(p_property uuid, p_lease uuid, p_tenant uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(p_property,
    (SELECT u.property_id FROM leases l JOIN units u ON u.id = l.unit_id WHERE l.id = p_lease),
    (SELECT u.property_id FROM tenants t JOIN units u ON u.id = t.unit_id WHERE t.id = p_tenant));
$$;
REVOKE ALL ON FUNCTION public.shared_document_property(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shared_document_property(uuid, uuid, uuid) TO authenticated;

CREATE POLICY shared_documents_manager_read ON public.shared_documents FOR SELECT TO authenticated
  USING (is_manager_for(shared_document_property(property_id, lease_id, tenant_id)));
-- The path must sit in the manager's own folder for that property: a row can never be pointed at someone else's file.
CREATE POLICY shared_documents_manager_insert ON public.shared_documents FOR INSERT TO authenticated
  WITH CHECK (uploaded_by = auth.uid()
    AND is_manager_for(shared_document_property(property_id, lease_id, tenant_id))
    AND starts_with(storage_path, 'shared/manager/' || shared_document_property(property_id, lease_id, tenant_id)::text || '/' || auth.uid()::text || '/'));
CREATE POLICY shared_documents_manager_delete ON public.shared_documents FOR DELETE TO authenticated
  USING (uploaded_by = auth.uid() AND is_manager_for(shared_document_property(property_id, lease_id, tenant_id)));

-- Files: shared/manager/<property>/<manager>/<file>. Reading goes through shared_documents_tenant_read_objects, which
-- allows exactly the files whose row the caller can see; a manager also sees their own folder (upload, clean-up).
CREATE FUNCTION public.is_my_manager_document(p_bucket text, p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_bucket = 'lease-documents' AND split_part(p_name, '/', 1) = 'shared' AND split_part(p_name, '/', 2) = 'manager'
     AND split_part(p_name, '/', 4) = auth.uid()::text
     AND split_part(p_name, '/', 3) IN (SELECT x::text FROM my_manager_property_ids() x);
$$;
REVOKE ALL ON FUNCTION public.is_my_manager_document(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_my_manager_document(text, text) TO authenticated;
CREATE POLICY shared_documents_manager_objects_read ON storage.objects FOR SELECT TO authenticated USING (is_my_manager_document(bucket_id, name));
CREATE POLICY shared_documents_manager_objects_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (is_my_manager_document(bucket_id, name));
CREATE POLICY shared_documents_manager_objects_delete ON storage.objects FOR DELETE TO authenticated USING (is_my_manager_document(bucket_id, name));

COMMIT;
