-- STAGED_20261214180000_repair_photos.sql — NOT APPLIED. Requires owner approval.
-- Rollback: ROLLBACK_STAGED_20261214180000_repair_photos.sql
--
-- Repair photos as evidence:
--   1. Managers can open the photos of tickets at their assigned properties (until now only the owner could).
--   2. Tenants can add photos to their own ticket until it is resolved, not only while it is "open": in an emergency
--      the pictures come after the report, when a plumber is often already assigned.
--   3. Tenants and managers can add photos but never remove one from a ticket. The stored files already can't be
--      changed or deleted by them.
-- Everything else a tenant or manager may change is unchanged (requires STAGED_20261214000000_manager_ticket_updates).
BEGIN;

DO $$
BEGIN
  IF position('Managers may only update status, vendor, visit, notes and photos' IN coalesce(pg_get_functiondef(to_regprocedure('public.protect_maintenance_request_columns()')), '')) = 0 THEN
    RAISE EXCEPTION 'Repair photos: protect_maintenance_request_columns() differs from the expected version; review before replacing it';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname IN ('manager_read_maintenance_photos', 'tenant_add_photos_until_resolved')) THEN
    RAISE EXCEPTION 'Repair photos: already applied';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.protect_maintenance_request_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE
  v_allowed text[] := ARRAY['photos'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_landlord() THEN
    RETURN NEW;
  END IF;
  IF NOT coalesce(NEW.photos, '{}') @> coalesce(OLD.photos, '{}') THEN
    RAISE EXCEPTION 'Photos can be added to a maintenance request but not removed' USING ERRCODE = '42501';
  END IF;
  IF is_manager_for((SELECT u.property_id FROM units u WHERE u.id = OLD.unit_id)) THEN
    v_allowed := v_allowed || ARRAY['status','vendor_name','vendor_phone','scheduled_date','scheduled_time','notes','resolved_at','updated_at'];
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'Managers may only update status, vendor, visit, notes and photos on a maintenance request'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'Tenants may only attach photos to a maintenance request'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE POLICY tenant_add_photos_until_resolved ON public.maintenance_requests FOR UPDATE TO authenticated
  USING (status <> 'resolved' AND tenant_id IN (SELECT id FROM tenants WHERE user_id = auth.uid()))
  WITH CHECK (status <> 'resolved' AND tenant_id IN (SELECT id FROM tenants WHERE user_id = auth.uid()));

CREATE FUNCTION public.is_manager_for_request(p_request text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r JOIN units u ON u.id = r.unit_id WHERE r.id::text = p_request AND is_manager_for(u.property_id));
$$;
REVOKE ALL ON FUNCTION public.is_manager_for_request(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_manager_for_request(text) TO authenticated;
CREATE POLICY manager_read_maintenance_photos ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'maintenance-photos' AND public.is_manager_for_request((storage.foldername(name))[1]));

COMMIT;
