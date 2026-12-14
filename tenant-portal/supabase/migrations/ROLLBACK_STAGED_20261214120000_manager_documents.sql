-- Undoes STAGED_20261214120000_manager_documents.sql. Stops if documents use the new audience or category, so none is lost.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shared_documents WHERE audience = 'management' OR category = 'insurance') THEN
    RAISE EXCEPTION 'shared_documents has management or insurance documents: re-file or export them before rolling back';
  END IF;
END $$;
DROP POLICY IF EXISTS shared_documents_manager_objects_read ON storage.objects;
DROP POLICY IF EXISTS shared_documents_manager_objects_insert ON storage.objects;
DROP POLICY IF EXISTS shared_documents_manager_objects_delete ON storage.objects;
DROP POLICY IF EXISTS shared_documents_manager_read ON public.shared_documents;
DROP POLICY IF EXISTS shared_documents_manager_insert ON public.shared_documents;
DROP POLICY IF EXISTS shared_documents_manager_delete ON public.shared_documents;
DROP FUNCTION IF EXISTS public.is_my_manager_document(text, text);
DROP FUNCTION IF EXISTS public.shared_document_property(uuid, uuid, uuid);
ALTER TABLE public.shared_documents DROP CONSTRAINT shared_documents_audience_check, DROP CONSTRAINT shared_documents_category_check, DROP CONSTRAINT shared_documents_target_check,
  ADD CONSTRAINT shared_documents_audience_check CHECK (audience IN ('property','lease','tenant')),
  ADD CONSTRAINT shared_documents_category_check CHECK (category IN ('lease','addendum','renewal','move_in','notice','rules','other')),
  ADD CONSTRAINT shared_documents_check CHECK (
    (audience = 'property' AND property_id IS NOT NULL AND lease_id IS NULL AND tenant_id IS NULL) OR
    (audience = 'lease'  AND lease_id  IS NOT NULL AND property_id IS NULL AND tenant_id IS NULL) OR
    (audience = 'tenant' AND tenant_id IS NOT NULL AND property_id IS NULL AND lease_id  IS NULL));
COMMIT;
