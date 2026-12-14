-- Restores protect_maintenance_request_columns() as it was before STAGED_20261214000000_manager_ticket_updates.sql.
BEGIN;
CREATE OR REPLACE FUNCTION public.protect_maintenance_request_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_landlord() THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'photos') IS DISTINCT FROM (to_jsonb(OLD) - 'photos') THEN
    RAISE EXCEPTION 'Tenants may only attach photos to a maintenance request'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
COMMIT;
