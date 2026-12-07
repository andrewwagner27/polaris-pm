-- STAGED_20261208000000_lease_households.sql — NOT APPLIED. Requires owner approval.
-- Rollback: ROLLBACK_STAGED_20261208000000_lease_households.sql
--
-- Makes the LEASE the household: one rent obligation, one maintenance space, one management conversation,
-- one set of shared documents, any number of individually signed-in tenants. Tested on a real
-- Postgres + Supabase Auth + PostgREST stack (tests/db/lease-households.e2e.mjs, shared-maintenance.e2e.mjs).
--
-- 1. Applicable lease (fixes D8). lease_current_for_tenant(t): of the leases t is a member of, the one that
--    started most recently (start_date <= today); if none has started, the earliest upcoming one. A lease
--    whose end_date has passed stays current until a newer one starts (month-to-month holdover).
--    a2_pay_rent_internal used "LIMIT 1" over all memberships, so after a renewal it could price and lock the
--    OLD lease. It now uses this function (patched in place, the rest of the live body untouched).
-- 2. Household members. wp1_my_lease_tenant_ids() = my tenant ids + the members of my current lease whose
--    current lease is the same one; archived tenants are never members. wp1_my_current_lease_ids() = my
--    current lease(s). A removed co-tenant, a former household and the next household never overlap.
-- 3. Shared maintenance (previously this file alone): wp1_tenant_owns_request() means "filed by me or a
--    household member"; one SELECT policy on maintenance_requests. Internal comments stay landlord-only.
-- 4. Lease conversation. messages.lease_id is set ON INSERT, by trigger, from the tenant the message is
--    filed under (callers cannot choose WHICH lease). Members of that lease can read it. What is shared:
--      * every message from management (a staff sender) -> the household conversation;
--      * a tenant's message only when they send it to management (the client asks by sending a lease_id;
--        the trigger replaces it with the tenant's own current lease), and the AI's reply to it;
--      * a tenant's question to the AI assistant, and the AI's answer, stay private (lease_id NULL): only that
--        tenant and management can read them, as before. Rows that exist today keep
--    lease_id NULL and stay private to their tenant (no historical message is exposed to anyone new). After a
--    renewal the members keep reading the earlier lease's conversation (wp1_my_lease_ids).
--    Individual unread state: message_reads (one "read up to" time per person per lease) +
--    my_unread_message_count() / mark_lease_messages_read(). my_lease_members() gives first names for
--    sender attribution.
-- 5. Shared documents. shared_documents rows (audience property | lease | tenant) point at ONE object in the
--    existing private lease-documents bucket. A tenant may read an object only if a document row they can
--    see points at it. Existing tenants.lease_document_url documents are untouched (personal).
-- 6. Lease management for the landlord: lease_create / lease_add_tenant / lease_remove_tenant /
--    lease_set_dates / lease_end / lease_renew (SECURITY DEFINER, landlord only). They keep the legacy
--    tenants.lease_start/lease_end in step and never create a second rent obligation; ending or renewing
--    voids the old lease's not-yet-due schedule rent (a2 void, with a reason) and closes its schedule.
-- 7. One rent schedule per lease (fixes D5 double billing): a recurring Rent schedule inserted for a tenant
--    on a lease is stamped with that lease, and a second active Rent schedule for the same lease is refused.
--
-- Data: no existing row is changed. Only new rows and new columns (messages.lease_id if missing).
BEGIN;

DO $$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(f, ', ') INTO v_bad FROM unnest(ARRAY[
    'public.wp1_tenant_owns_request(text)', 'public.wp1_my_property_ids()', 'public.wp1_my_tenant_ids()',
    'public.is_landlord()', 'public.a2_today()', 'public.a2_cat(text)', 'public.a2_pay_rent_internal(uuid)',
    'public.wp1_is_staff_user(uuid)']) f
  WHERE to_regprocedure(f) IS NULL;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'lease households: missing prerequisite functions: %', v_bad; END IF;
  IF to_regclass('public.lease_tenants') IS NULL THEN
    RAISE EXCEPTION 'lease_tenants is required (20261201000000_lease_financial_boundary)';
  END IF;
  IF to_regprocedure('public.lease_current_for_tenant(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'STAGED_20261208000000 has already been applied';
  END IF;
  IF to_regclass('public.shared_documents') IS NOT NULL OR to_regclass('public.message_reads') IS NOT NULL THEN
    RAISE EXCEPTION 'shared_documents or message_reads already exists: inspect before applying';
  END IF;
  -- a2_pay_rent_internal must contain the statement patched in §1
  IF pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure)
     !~ 'SELECT lt\.lease_id INTO v_lease_id\s+FROM lease_tenants lt WHERE lt\.tenant_id = p_tenant LIMIT 1;' THEN
    RAISE EXCEPTION 'a2_pay_rent_internal differs from the reviewed version: inspect before applying';
  END IF;
END $$;

-- ── 1. Applicable lease ─────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.lease_current_for_tenant(p_tenant uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.id FROM lease_tenants lt JOIN leases l ON l.id = lt.lease_id
   WHERE lt.tenant_id = p_tenant
   ORDER BY (l.start_date <= a2_today()) DESC,
            CASE WHEN l.start_date <= a2_today() THEN l.start_date END DESC NULLS LAST,
            l.start_date ASC, l.created_at DESC
   LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.lease_current_for_tenant(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lease_current_for_tenant(uuid) TO service_role;

-- The tenant's own current lease, for the signed-in tenant (or the landlord) — used by the app.
CREATE FUNCTION public.my_current_lease(p_tenant uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT lease_current_for_tenant(t.id) FROM tenants t
   WHERE t.id = p_tenant AND (t.user_id = auth.uid() OR is_landlord());
$$;
REVOKE EXECUTE ON FUNCTION public.my_current_lease(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_current_lease(uuid) TO authenticated, service_role;

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure);
  d := regexp_replace(d, 'SELECT lt\.lease_id INTO v_lease_id\s+FROM lease_tenants lt WHERE lt\.tenant_id = p_tenant LIMIT 1;',
                      'v_lease_id := lease_current_for_tenant(p_tenant);  -- STAGED_20261208: applicable lease');
  EXECUTE d;
END $$;

-- ── 2. Household membership ─────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.wp1_my_current_lease_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT lease_current_for_tenant(t.id) FROM tenants t
   WHERE t.user_id = auth.uid() AND coalesce(t.archived, false) = false
     AND lease_current_for_tenant(t.id) IS NOT NULL;
$$;

CREATE FUNCTION public.wp1_my_lease_tenant_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id FROM tenants t WHERE t.user_id = auth.uid()
  UNION
  SELECT mate.tenant_id
    FROM lease_tenants mate
    JOIN tenants mt ON mt.id = mate.tenant_id
   WHERE mate.lease_id IN (SELECT public.wp1_my_current_lease_ids())
     AND coalesce(mt.archived, false) = false
     AND lease_current_for_tenant(mt.id) = mate.lease_id;
$$;

-- First names of the people in my household, for "sent by" labels (no email, phone or other personal data).
CREATE FUNCTION public.my_lease_members()
RETURNS TABLE (lease_id uuid, tenant_id uuid, user_id uuid, first_name text, is_me boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT lease_current_for_tenant(t.id), t.id, t.user_id,
         nullif(split_part(btrim(coalesce(t.name, '')), ' ', 1), ''), t.user_id = auth.uid()
    FROM tenants t
   WHERE t.id IN (SELECT public.wp1_my_lease_tenant_ids())
     AND coalesce(t.archived, false) = false;
$$;

REVOKE EXECUTE ON FUNCTION public.wp1_my_current_lease_ids(), public.wp1_my_lease_tenant_ids(), public.my_lease_members()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wp1_my_current_lease_ids(), public.wp1_my_lease_tenant_ids(), public.my_lease_members()
  TO authenticated;

-- ── 3. Shared maintenance ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.wp1_tenant_owns_request(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r
                 WHERE r.id::text = p AND r.tenant_id IN (SELECT public.wp1_my_lease_tenant_ids()));
$$;

CREATE POLICY lease_members_read_requests ON public.maintenance_requests FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_lease_tenant_ids()));

-- ── 4. Lease conversation ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS lease_id uuid;
CREATE INDEX IF NOT EXISTS messages_lease_created_idx ON public.messages (lease_id, created_at) WHERE lease_id IS NOT NULL;

-- The lease is derived, never chosen by the caller: a tenant cannot post into (or read from) another lease.
CREATE FUNCTION public.messages_stamp_lease() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN
    NEW.lease_id := NULL;
  ELSIF NEW.sender_id IS NOT NULL AND public.wp1_is_staff_user(NEW.sender_id) THEN
    NEW.lease_id := lease_current_for_tenant(NEW.tenant_id);            -- management -> the household
  ELSIF NEW.lease_id IS NOT NULL THEN
    NEW.lease_id := lease_current_for_tenant(NEW.tenant_id);            -- sent to management: MY lease, never another
  END IF;                                                               -- otherwise private (assistant chat)
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.messages_stamp_lease() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER messages_stamp_lease BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.messages_stamp_lease();

-- Any lease the caller is STILL a member of (not archived): a renewal keeps the household's history readable.
-- A removed co-tenant (membership deleted) or an archived former tenant loses the household thread; their own
-- messages stay readable through the existing per-tenant policy.
CREATE FUNCTION public.wp1_my_lease_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT lt.lease_id FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
   WHERE t.user_id = auth.uid() AND coalesce(t.archived, false) = false;
$$;
REVOKE EXECUTE ON FUNCTION public.wp1_my_lease_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wp1_my_lease_ids() TO authenticated;

CREATE POLICY lease_members_read_messages ON public.messages FOR SELECT TO authenticated
  USING (lease_id IS NOT NULL AND lease_id IN (SELECT public.wp1_my_lease_ids()));

CREATE TABLE public.message_reads (
  user_id      uuid        NOT NULL DEFAULT auth.uid(),
  lease_id     uuid        NOT NULL REFERENCES public.leases(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lease_id)
);
ALTER TABLE public.message_reads ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.message_reads TO authenticated;
GRANT ALL ON public.message_reads TO service_role;
CREATE POLICY message_reads_own ON public.message_reads FOR SELECT TO authenticated USING (user_id = auth.uid());

-- Unread for the signed-in tenant: lease messages not sent by me and newer than my own read mark, plus the
-- legacy per-tenant thread (lease_id NULL) addressed to me and not marked read.
CREATE FUNCTION public.my_unread_message_count() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ((SELECT count(*) FROM messages m
             WHERE m.lease_id IN (SELECT public.wp1_my_current_lease_ids())
               AND m.sender_id IS DISTINCT FROM auth.uid()
               AND m.created_at > coalesce((SELECT r.last_read_at FROM message_reads r
                                             WHERE r.user_id = auth.uid() AND r.lease_id = m.lease_id), '-infinity'))
        + (SELECT count(*) FROM messages m
            WHERE m.lease_id IS NULL AND m.recipient_id = auth.uid() AND m.read = false
              AND m.tenant_id IN (SELECT public.wp1_my_tenant_ids())))::int;
$$;

-- Marks MY view read (other members keep their own unread state). Legacy rows addressed to me get read = true.
CREATE FUNCTION public.mark_lease_messages_read() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO message_reads (user_id, lease_id, last_read_at)
  SELECT auth.uid(), l, now() FROM public.wp1_my_current_lease_ids() l
  ON CONFLICT (user_id, lease_id) DO UPDATE SET last_read_at = excluded.last_read_at;
  UPDATE messages SET read = true
   WHERE lease_id IS NULL AND recipient_id = auth.uid() AND read = false
     AND tenant_id IN (SELECT public.wp1_my_tenant_ids());
$$;
REVOKE EXECUTE ON FUNCTION public.my_unread_message_count(), public.mark_lease_messages_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_unread_message_count(), public.mark_lease_messages_read() TO authenticated;

-- ── 5. Shared documents ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE public.shared_documents (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  audience     text        NOT NULL CHECK (audience IN ('property', 'lease', 'tenant')),
  property_id  uuid        REFERENCES public.properties(id),
  lease_id     uuid        REFERENCES public.leases(id),
  tenant_id    uuid        REFERENCES public.tenants(id),
  title        text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  category     text        NOT NULL DEFAULT 'lease'
               CHECK (category IN ('lease', 'addendum', 'renewal', 'move_in', 'notice', 'rules', 'other')),
  storage_path text        NOT NULL UNIQUE,
  uploaded_by  uuid        DEFAULT auth.uid(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((audience = 'property' AND property_id IS NOT NULL AND lease_id IS NULL AND tenant_id IS NULL)
      OR (audience = 'lease'    AND lease_id IS NOT NULL AND property_id IS NULL AND tenant_id IS NULL)
      OR (audience = 'tenant'   AND tenant_id IS NOT NULL AND property_id IS NULL AND lease_id IS NULL))
);
CREATE INDEX shared_documents_lease_idx ON public.shared_documents (lease_id) WHERE lease_id IS NOT NULL;
CREATE INDEX shared_documents_property_idx ON public.shared_documents (property_id) WHERE property_id IS NOT NULL;
ALTER TABLE public.shared_documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.shared_documents TO authenticated;
GRANT ALL ON public.shared_documents TO service_role;
CREATE POLICY shared_documents_landlord ON public.shared_documents FOR ALL TO authenticated
  USING (is_landlord()) WITH CHECK (is_landlord());
CREATE POLICY shared_documents_tenant_read ON public.shared_documents FOR SELECT TO authenticated
  -- lease documents: any lease I'm still a (non-archived) member of, like the conversation, so a renewal keeps
  -- the executed original visible to the household; the next household is never a member of it.
  USING ((audience = 'lease' AND lease_id IN (SELECT public.wp1_my_lease_ids()))
      OR (audience = 'property' AND property_id IN (
            SELECT u.property_id FROM tenants t JOIN units u ON u.id = t.unit_id
             WHERE t.user_id = auth.uid() AND coalesce(t.archived, false) = false))
      OR (audience = 'tenant' AND tenant_id IN (SELECT public.wp1_my_tenant_ids())));

-- The file itself: readable by a tenant only through a document row they can see (that row's RLS applies).
-- Landlord upload/read is the existing wp1_landlord_all_objects policy.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE $p$CREATE POLICY shared_documents_tenant_read_objects ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id = 'lease-documents' AND name LIKE 'shared/%'
             AND EXISTS (SELECT 1 FROM public.shared_documents d WHERE d.storage_path = name))$p$;
  END IF;
END $$;

-- ── 6. Lease management (landlord) ──────────────────────────────────────────────────────────────────
CREATE FUNCTION public.lease_require_landlord() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_landlord() THEN RAISE EXCEPTION 'Only management can change leases' USING ERRCODE = '42501'; END IF;
END $$;

-- Keep the legacy per-tenant dates (used by existing screens) equal to the lease.
CREATE FUNCTION public.lease_sync_member_dates(p_lease uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE tenants t SET lease_start = l.start_date, lease_end = l.end_date
    FROM leases l JOIN lease_tenants lt ON lt.lease_id = l.id
   WHERE l.id = p_lease AND t.id = lt.tenant_id AND lease_current_for_tenant(t.id) = l.id;
$$;

-- Close a lease's rent: schedules end on p_end; schedule rent for later months (not yet due) is voided.
CREATE FUNCTION public.lease_close_rent(p_lease uuid, p_end date, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  UPDATE recurring_charges SET end_date = p_end
   WHERE lease_id = p_lease AND (end_date IS NULL OR end_date > p_end);
  UPDATE tenant_charges SET voided_at = now(), voided_by = auth.uid(), void_reason = p_reason
   WHERE lease_id = p_lease AND source = 'schedule' AND voided_at IS NULL AND due_date > p_end;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE FUNCTION public.lease_create(p_unit uuid, p_start date, p_end date, p_tenants uuid[], p_monthly_rent numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_t uuid; v_bad int;
BEGIN
  PERFORM lease_require_landlord();
  IF p_start IS NULL THEN RAISE EXCEPTION 'A start date is required'; END IF;
  IF p_end IS NOT NULL AND p_end < p_start THEN RAISE EXCEPTION 'The end date is before the start date'; END IF;
  IF coalesce(array_length(p_tenants, 1), 0) = 0 THEN RAISE EXCEPTION 'Add at least one tenant to the lease'; END IF;
  SELECT count(*) INTO v_bad FROM unnest(p_tenants) x
   WHERE NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = x AND t.unit_id = p_unit AND coalesce(t.archived, false) = false);
  IF v_bad > 0 THEN RAISE EXCEPTION 'Every tenant must be an active tenant of this unit'; END IF;
  IF EXISTS (SELECT 1 FROM leases l WHERE l.unit_id = p_unit
              AND l.start_date <= coalesce(p_end, 'infinity'::date)
              AND coalesce(l.end_date, 'infinity'::date) >= p_start) THEN
    RAISE EXCEPTION 'This unit already has a lease for those dates. End it, or use Renew.';
  END IF;
  IF p_monthly_rent IS NOT NULL AND p_monthly_rent <= 0 THEN RAISE EXCEPTION 'Monthly rent must be more than $0'; END IF;
  INSERT INTO leases (unit_id, start_date, end_date) VALUES (p_unit, p_start, p_end) RETURNING id INTO v_id;
  FOREACH v_t IN ARRAY p_tenants LOOP
    INSERT INTO lease_tenants (lease_id, tenant_id, joined_at) VALUES (v_id, v_t, p_start) ON CONFLICT DO NOTHING;
  END LOOP;
  IF p_monthly_rent IS NOT NULL THEN
    INSERT INTO recurring_charges (tenant_id, lease_id, category, amount, start_date, end_date)
    VALUES (p_tenants[1], v_id, 'Rent', p_monthly_rent, p_start, p_end);
  END IF;
  PERFORM lease_sync_member_dates(v_id);
  RETURN v_id;
END $$;

CREATE FUNCTION public.lease_add_tenant(p_lease uuid, p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_unit uuid; v_other uuid;
BEGIN
  PERFORM lease_require_landlord();
  SELECT unit_id INTO v_unit FROM leases WHERE id = p_lease;
  IF v_unit IS NULL THEN RAISE EXCEPTION 'Lease not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = p_tenant AND unit_id = v_unit AND coalesce(archived, false) = false) THEN
    RAISE EXCEPTION 'The tenant must be an active tenant of this unit';
  END IF;
  v_other := lease_current_for_tenant(p_tenant);
  IF v_other IS NOT NULL AND v_other <> p_lease AND EXISTS (
       SELECT 1 FROM leases WHERE id = v_other AND (end_date IS NULL OR end_date >= a2_today())) THEN
    RAISE EXCEPTION 'This tenant is on another current lease. Remove them from it first.';
  END IF;
  -- Membership only: the lease's one rent schedule is unchanged, so no second obligation is created.
  INSERT INTO lease_tenants (lease_id, tenant_id, joined_at) VALUES (p_lease, p_tenant, a2_today()) ON CONFLICT DO NOTHING;
  PERFORM lease_sync_member_dates(p_lease);
END $$;

CREATE FUNCTION public.lease_remove_tenant(p_lease uuid, p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_next uuid;
BEGIN
  PERFORM lease_require_landlord();
  IF NOT EXISTS (SELECT 1 FROM lease_tenants WHERE lease_id = p_lease AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'That tenant is not on this lease';
  END IF;
  SELECT lt.tenant_id INTO v_next FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
   WHERE lt.lease_id = p_lease AND lt.tenant_id <> p_tenant AND coalesce(t.archived, false) = false
   ORDER BY lt.joined_at, lt.created_at LIMIT 1;
  IF v_next IS NULL THEN RAISE EXCEPTION 'This is the last tenant on the lease. End the lease instead.'; END IF;
  -- The lease's rent schedule must stay attached to an active member (schedules of archived tenants stop billing).
  UPDATE recurring_charges SET tenant_id = v_next WHERE lease_id = p_lease AND tenant_id = p_tenant;
  -- Membership ends; payments, charges and messages they made keep their tenant and lease attribution.
  DELETE FROM lease_tenants WHERE lease_id = p_lease AND tenant_id = p_tenant;
END $$;

CREATE FUNCTION public.lease_set_dates(p_lease uuid, p_start date, p_end date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_unit uuid;
BEGIN
  PERFORM lease_require_landlord();
  SELECT unit_id INTO v_unit FROM leases WHERE id = p_lease;
  IF v_unit IS NULL THEN RAISE EXCEPTION 'Lease not found'; END IF;
  IF p_start IS NULL THEN RAISE EXCEPTION 'A start date is required'; END IF;
  IF p_end IS NOT NULL AND p_end < p_start THEN RAISE EXCEPTION 'The end date is before the start date'; END IF;
  IF EXISTS (SELECT 1 FROM leases l WHERE l.unit_id = v_unit AND l.id <> p_lease
              AND l.start_date <= coalesce(p_end, 'infinity'::date)
              AND coalesce(l.end_date, 'infinity'::date) >= p_start) THEN
    RAISE EXCEPTION 'Those dates overlap another lease on this unit';
  END IF;
  UPDATE leases SET start_date = p_start, end_date = p_end WHERE id = p_lease;
  PERFORM lease_sync_member_dates(p_lease);
END $$;

CREATE FUNCTION public.lease_end(p_lease uuid, p_end date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_start date; v_n int;
BEGIN
  PERFORM lease_require_landlord();
  SELECT start_date INTO v_start FROM leases WHERE id = p_lease;
  IF v_start IS NULL THEN RAISE EXCEPTION 'Lease not found'; END IF;
  IF p_end IS NULL OR p_end < v_start THEN RAISE EXCEPTION 'Choose an end date on or after the lease start'; END IF;
  UPDATE leases SET end_date = p_end WHERE id = p_lease;
  v_n := lease_close_rent(p_lease, p_end, 'Lease ended ' || p_end);
  PERFORM lease_sync_member_dates(p_lease);
  RETURN v_n;
END $$;

-- Renewal: a NEW lease for the same household (history stays with the old one). Old lease ends the day before.
CREATE FUNCTION public.lease_renew(p_lease uuid, p_start date, p_end date, p_monthly_rent numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old leases%ROWTYPE; v_id uuid; v_rent numeric; v_first uuid;
BEGIN
  PERFORM lease_require_landlord();
  SELECT * INTO v_old FROM leases WHERE id = p_lease;
  IF v_old.id IS NULL THEN RAISE EXCEPTION 'Lease not found'; END IF;
  IF p_start IS NULL OR p_start <= v_old.start_date THEN RAISE EXCEPTION 'The renewal must start after the current lease started'; END IF;
  IF p_end IS NOT NULL AND p_end < p_start THEN RAISE EXCEPTION 'The end date is before the start date'; END IF;
  IF EXISTS (SELECT 1 FROM leases l WHERE l.unit_id = v_old.unit_id AND l.id <> p_lease AND l.start_date >= p_start) THEN
    RAISE EXCEPTION 'This unit already has a later lease';
  END IF;
  SELECT lt.tenant_id INTO v_first FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
   WHERE lt.lease_id = p_lease AND coalesce(t.archived, false) = false ORDER BY lt.joined_at, lt.created_at LIMIT 1;
  IF v_first IS NULL THEN RAISE EXCEPTION 'The lease has no active tenants to renew'; END IF;
  SELECT amount INTO v_rent FROM recurring_charges
   WHERE lease_id = p_lease AND a2_cat(category) = 'rent' ORDER BY start_date DESC NULLS LAST LIMIT 1;
  v_rent := coalesce(p_monthly_rent, v_rent);
  IF v_rent IS NOT NULL AND v_rent <= 0 THEN RAISE EXCEPTION 'Monthly rent must be more than $0'; END IF;

  UPDATE leases SET end_date = p_start - 1 WHERE id = p_lease AND (end_date IS NULL OR end_date >= p_start);
  PERFORM lease_close_rent(p_lease, p_start - 1, 'Lease renewed from ' || p_start);
  INSERT INTO leases (unit_id, start_date, end_date) VALUES (v_old.unit_id, p_start, p_end) RETURNING id INTO v_id;
  INSERT INTO lease_tenants (lease_id, tenant_id, joined_at)
  SELECT v_id, lt.tenant_id, p_start FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
   WHERE lt.lease_id = p_lease AND coalesce(t.archived, false) = false;
  IF v_rent IS NOT NULL THEN
    INSERT INTO recurring_charges (tenant_id, lease_id, category, amount, start_date, end_date)
    VALUES (v_first, v_id, 'Rent', v_rent, p_start, p_end);
  END IF;
  PERFORM lease_sync_member_dates(v_id);
  RETURN v_id;
END $$;

REVOKE EXECUTE ON FUNCTION public.lease_require_landlord(), public.lease_sync_member_dates(uuid),
  public.lease_close_rent(uuid, date, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.lease_create(uuid, date, date, uuid[], numeric), public.lease_add_tenant(uuid, uuid),
  public.lease_remove_tenant(uuid, uuid), public.lease_set_dates(uuid, date, date), public.lease_end(uuid, date),
  public.lease_renew(uuid, date, date, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lease_create(uuid, date, date, uuid[], numeric), public.lease_add_tenant(uuid, uuid),
  public.lease_remove_tenant(uuid, uuid), public.lease_set_dates(uuid, date, date), public.lease_end(uuid, date),
  public.lease_renew(uuid, date, date, numeric) TO authenticated;

-- ── 7. One rent schedule per lease ──────────────────────────────────────────────────────────────────
CREATE FUNCTION public.recurring_rent_one_per_lease() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF a2_cat(NEW.category) <> 'rent' THEN RETURN NEW; END IF;
  IF NEW.lease_id IS NULL AND NEW.tenant_id IS NOT NULL THEN
    NEW.lease_id := lease_current_for_tenant(NEW.tenant_id);
  END IF;
  IF NEW.lease_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM recurring_charges r
        WHERE r.lease_id = NEW.lease_id AND r.id <> NEW.id AND a2_cat(r.category) = 'rent'
          AND lower(coalesce(to_jsonb(r)->>'status', 'active')) = 'active'
          AND coalesce(r.start_date, '-infinity'::date) <= coalesce(NEW.end_date, 'infinity'::date)
          AND coalesce(r.end_date, 'infinity'::date) >= coalesce(NEW.start_date, '-infinity'::date)) THEN
    RAISE EXCEPTION 'This lease already has a rent schedule. Rent is one obligation per lease, shared by every tenant on it: edit or end that schedule instead.';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.recurring_rent_one_per_lease() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER recurring_rent_one_per_lease BEFORE INSERT ON public.recurring_charges
  FOR EACH ROW EXECUTE FUNCTION public.recurring_rent_one_per_lease();

COMMIT;
