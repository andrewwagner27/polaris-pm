-- Rollback for STAGED_20261208000000_lease_households.sql.
-- Restores the verbatim wp1_tenant_owns_request (20261108120000 §2.1) and the original lease lookup in
-- a2_pay_rent_internal; removes the policies, triggers, functions and the two new tables.
-- KEEPS data that was created while the migration was live:
--   * messages.lease_id (column and values) — harmless once the policy is gone; messages return to
--     per-tenant visibility.
--   * leases / lease_tenants / recurring_charges rows created through the lease actions.
--   * shared_documents is DROPPED only if it is empty; otherwise the rollback stops so the files can be
--     re-assigned first (the objects stay in storage either way).
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.shared_documents') IS NOT NULL AND EXISTS (SELECT 1 FROM public.shared_documents) THEN
    RAISE EXCEPTION 'shared_documents has rows: re-assign or export them before rolling back';
  END IF;
END $$;

DROP TRIGGER IF EXISTS recurring_rent_one_per_lease ON public.recurring_charges;
DROP FUNCTION IF EXISTS public.recurring_rent_one_per_lease();
DROP FUNCTION IF EXISTS public.lease_create(uuid, date, date, uuid[], numeric);
DROP FUNCTION IF EXISTS public.lease_add_tenant(uuid, uuid);
DROP FUNCTION IF EXISTS public.lease_remove_tenant(uuid, uuid);
DROP FUNCTION IF EXISTS public.lease_set_dates(uuid, date, date);
DROP FUNCTION IF EXISTS public.lease_end(uuid, date);
DROP FUNCTION IF EXISTS public.lease_renew(uuid, date, date, numeric);
DROP FUNCTION IF EXISTS public.lease_close_rent(uuid, date, text);
DROP FUNCTION IF EXISTS public.lease_sync_member_dates(uuid);
DROP FUNCTION IF EXISTS public.lease_require_landlord();

DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS shared_documents_tenant_read_objects ON storage.objects';
  END IF;
END $$;
DROP TABLE IF EXISTS public.shared_documents;

DROP FUNCTION IF EXISTS public.my_unread_message_count();
DROP FUNCTION IF EXISTS public.mark_lease_messages_read();
DROP TABLE IF EXISTS public.message_reads;
DROP POLICY IF EXISTS lease_members_read_messages ON public.messages;
DROP TRIGGER IF EXISTS messages_stamp_lease ON public.messages;
DROP FUNCTION IF EXISTS public.messages_stamp_lease();
DROP FUNCTION IF EXISTS public.wp1_my_lease_ids();

DROP POLICY IF EXISTS lease_members_read_requests ON public.maintenance_requests;
CREATE OR REPLACE FUNCTION public.wp1_tenant_owns_request(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r JOIN tenants t ON t.id = r.tenant_id
                 WHERE r.id::text = p AND t.user_id = auth.uid());
$$;
DROP FUNCTION IF EXISTS public.my_lease_members();
DROP FUNCTION IF EXISTS public.wp1_my_lease_tenant_ids();
DROP FUNCTION IF EXISTS public.wp1_my_current_lease_ids();

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure);
  d := replace(d, 'v_lease_id := lease_current_for_tenant(p_tenant);  -- STAGED_20261208: applicable lease',
               E'SELECT lt.lease_id INTO v_lease_id\n    FROM lease_tenants lt WHERE lt.tenant_id = p_tenant LIMIT 1;');
  EXECUTE d;
END $$;
DROP FUNCTION IF EXISTS public.my_current_lease(uuid);
DROP FUNCTION IF EXISTS public.lease_current_for_tenant(uuid);

COMMIT;
