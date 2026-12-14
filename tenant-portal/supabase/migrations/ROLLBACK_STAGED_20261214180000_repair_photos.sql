-- Undoes STAGED_20261214180000_repair_photos.sql: back to the function from STAGED_20261214000000_manager_ticket_updates.sql.
BEGIN;
DROP POLICY IF EXISTS manager_read_maintenance_photos ON storage.objects;
DROP POLICY IF EXISTS tenant_add_photos_until_resolved ON public.maintenance_requests;
DROP FUNCTION IF EXISTS public.is_manager_for_request(text);
CREATE OR REPLACE FUNCTION public.protect_maintenance_request_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE
  v_allowed text[] := ARRAY['photos'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_landlord() THEN
    RETURN NEW;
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
COMMIT;
