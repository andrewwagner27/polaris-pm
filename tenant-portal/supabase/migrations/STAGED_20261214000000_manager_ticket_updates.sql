-- STAGED_20261214000000_manager_ticket_updates.sql — NOT APPLIED. Requires owner approval.
-- Rollback: ROLLBACK_STAGED_20261214000000_manager_ticket_updates.sql
--
-- Managers can't save repair updates. The policy "manager can update assigned maintenance" (20261210000000) allows
-- them, but the older trigger protect_maintenance_request_columns() treats everyone who isn't the landlord as a
-- tenant and refuses any change except photos ("Tenants may only attach photos to a maintenance request").
--
-- This lets a manager change day-to-day fields on tickets of their assigned properties: status, vendor name and phone,
-- visit date and time, internal notes, resolved date. Everything else stays refused for managers: costs, quotes,
-- invoices, owner approval, vendor links and PINs, billing, tenant, unit, title and description. Tenants and the
-- landlord are unaffected.
BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.is_manager_for(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Manager ticket updates: is_manager_for() missing (apply 20261210000000 first)';
  END IF;
  IF position('Tenants may only attach photos' IN coalesce(pg_get_functiondef(to_regprocedure('public.protect_maintenance_request_columns()')), '')) = 0 THEN
    RAISE EXCEPTION 'Manager ticket updates: protect_maintenance_request_columns() is missing or differs from the expected version; review before replacing it';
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
