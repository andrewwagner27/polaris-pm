-- ============================================================
-- Manager Workspace (ENT-002 partial) â€” property manager role, invitations,
-- property assignments, approval requests, audit log, and RLS extensions.
--
-- Parts:
--   Part 0  Preconditions
--   Part 1  Schema: tables + indexes
--   Part 2  Helper functions: is_manager_for(), my_manager_property_ids()
--   Part 3  RLS: new manager policies on existing tables
--   Part 4  Grants
--   Part 5  Postconditions
-- ============================================================

BEGIN;

-- ============================================================
-- PART 0: Preconditions
-- ============================================================
DO $$
BEGIN
  IF to_regclass('public.manager_property_assignments') IS NOT NULL THEN
    RAISE EXCEPTION 'Manager workspace: already applied (manager_property_assignments exists)';
  END IF;
  IF to_regprocedure('public.is_landlord()') IS NULL THEN
    RAISE EXCEPTION 'Manager workspace: is_landlord() missing (run base RLS migrations first)';
  END IF;
END $$;

-- ============================================================
-- PART 1: Schema
-- ============================================================

-- Invitations from an owner to a future property manager by email.
CREATE TABLE public.manager_invitations (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  invited_by    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email         text        NOT NULL CHECK (email = lower(trim(email)) AND length(email) >= 3),
  token         text        NOT NULL UNIQUE DEFAULT encode(extensions.gen_random_bytes(32), 'hex'),
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','expired','revoked')),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at   timestamptz,
  accepted_by   uuid        REFERENCES auth.users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.manager_invitations (email);
CREATE INDEX ON public.manager_invitations (invited_by);
CREATE INDEX ON public.manager_invitations (token) WHERE status = 'pending';

-- Which properties a manager (by auth user id) is assigned to.
CREATE TABLE public.manager_property_assignments (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_user_id uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  property_id     uuid        NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  assigned_by     uuid        NOT NULL REFERENCES auth.users(id),
  assigned_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (manager_user_id, property_id)
);
CREATE INDEX ON public.manager_property_assignments (manager_user_id);
CREATE INDEX ON public.manager_property_assignments (property_id);

-- Owner-approval queue: manager submits a decision for owner review.
CREATE TABLE public.manager_approval_requests (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id     uuid        NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  submitted_by    uuid        NOT NULL REFERENCES auth.users(id),
  kind            text        NOT NULL CHECK (kind IN (
    'maintenance_spend','lease_renewal','lease_concession',
    'payment_plan','fee_waiver','other'
  )),
  title           text        NOT NULL,
  description     text,
  recommendation  text,
  amount_cents    bigint,
  due_date        date,
  -- optional links to source records
  maintenance_request_id  uuid REFERENCES public.maintenance_requests(id),
  tenant_id               uuid REFERENCES public.tenants(id),
  -- resolution
  status          text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','info_requested','resolved')),
  resolved_by     uuid        REFERENCES auth.users(id),
  resolved_at     timestamptz,
  resolution_note text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.manager_approval_requests (property_id, status);
CREATE INDEX ON public.manager_approval_requests (submitted_by);

-- Append-only audit log for manager and owner admin actions.
CREATE TABLE public.manager_audit_log (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id      uuid        REFERENCES auth.users(id),
  action        text        NOT NULL,
  target_user_id uuid       REFERENCES auth.users(id),
  property_id   uuid        REFERENCES public.properties(id),
  details       jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.manager_audit_log (actor_id, created_at DESC);
CREATE INDEX ON public.manager_audit_log (property_id, created_at DESC);

-- Manager operational notes (internal, not visible to tenants).
CREATE TABLE public.manager_notes (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id       uuid        NOT NULL REFERENCES auth.users(id),
  property_id     uuid        REFERENCES public.properties(id) ON DELETE CASCADE,
  unit_id         uuid        REFERENCES public.units(id) ON DELETE CASCADE,
  tenant_id       uuid        REFERENCES public.tenants(id) ON DELETE SET NULL,
  maintenance_request_id uuid REFERENCES public.maintenance_requests(id) ON DELETE SET NULL,
  body            text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.manager_notes (property_id);
CREATE INDEX ON public.manager_notes (author_id);

-- Prevent audit log mutations.
CREATE FUNCTION public.manager_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'manager_audit_log is append-only';
END $$;
CREATE TRIGGER manager_audit_append_only
  BEFORE UPDATE OR DELETE ON public.manager_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.manager_audit_append_only();

-- updated_at triggers (CREATE OR REPLACE in case it already exists from another migration)
CREATE OR REPLACE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

CREATE TRIGGER manager_approval_requests_updated_at
  BEFORE UPDATE ON public.manager_approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER manager_notes_updated_at
  BEFORE UPDATE ON public.manager_notes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================
-- PART 2: Helper functions
-- ============================================================

-- Returns the set of property IDs the current user is an active manager for.
CREATE FUNCTION public.my_manager_property_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT mpa.property_id
  FROM manager_property_assignments mpa
  JOIN profiles p ON p.id = auth.uid() AND p.role = 'manager'
  WHERE mpa.manager_user_id = auth.uid();
$$;

-- Returns all unit IDs in the manager's assigned properties.
-- SECURITY DEFINER so the inner query on units bypasses units RLS,
-- preventing the units->tenants->units infinite-recursion cycle.
CREATE OR REPLACE FUNCTION public.my_manager_unit_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id FROM units u
  WHERE u.property_id IN (SELECT my_manager_property_ids());
$$;

-- Returns true if the current user is a manager assigned to the given property.
CREATE FUNCTION public.is_manager_for(p_property_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM manager_property_assignments mpa
    JOIN profiles p ON p.id = auth.uid() AND p.role = 'manager'
    WHERE mpa.manager_user_id = auth.uid()
      AND mpa.property_id = p_property_id
  );
$$;

-- Returns true if the current user is staff (landlord or any active manager).
CREATE FUNCTION public.is_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND role IN ('landlord','manager')
  );
$$;

-- ============================================================
-- PART 3: RLS policies
-- ============================================================

-- â”€â”€ manager_invitations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ALTER TABLE public.manager_invitations ENABLE ROW LEVEL SECURITY;
-- Owners see invitations they sent
CREATE POLICY "owner can read own invitations"
  ON public.manager_invitations FOR SELECT
  USING (is_landlord() AND invited_by = auth.uid());
-- Owners create invitations
CREATE POLICY "owner can insert invitations"
  ON public.manager_invitations FOR INSERT
  WITH CHECK (is_landlord() AND invited_by = auth.uid());
-- Owners can revoke/expire their own invitations
CREATE POLICY "owner can update own invitations"
  ON public.manager_invitations FOR UPDATE
  USING (is_landlord() AND invited_by = auth.uid());
-- Authenticated users can read a pending invitation by token (for accept flow)
CREATE POLICY "anyone can read pending invitation by token"
  ON public.manager_invitations FOR SELECT
  USING (status = 'pending' AND expires_at > now());

-- â”€â”€ manager_property_assignments â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ALTER TABLE public.manager_property_assignments ENABLE ROW LEVEL SECURITY;
-- Owners see assignments for properties they own
CREATE POLICY "owner can read assignments"
  ON public.manager_property_assignments FOR SELECT
  USING (is_landlord());
-- Owners create assignments
CREATE POLICY "owner can insert assignments"
  ON public.manager_property_assignments FOR INSERT
  WITH CHECK (is_landlord() AND assigned_by = auth.uid());
-- Owners can remove assignments
CREATE POLICY "owner can delete assignments"
  ON public.manager_property_assignments FOR DELETE
  USING (is_landlord());
-- Managers can read their own assignments
CREATE POLICY "manager can read own assignments"
  ON public.manager_property_assignments FOR SELECT
  USING (manager_user_id = auth.uid());

-- â”€â”€ manager_approval_requests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ALTER TABLE public.manager_approval_requests ENABLE ROW LEVEL SECURITY;
-- Manager can submit requests for their assigned properties
CREATE POLICY "manager can insert approval requests"
  ON public.manager_approval_requests FOR INSERT
  WITH CHECK (is_manager_for(property_id) AND submitted_by = auth.uid());
-- Manager can read requests they submitted
CREATE POLICY "manager can read own approval requests"
  ON public.manager_approval_requests FOR SELECT
  USING (submitted_by = auth.uid() AND is_manager_for(property_id));
-- Owner can read all approval requests
CREATE POLICY "owner can read approval requests"
  ON public.manager_approval_requests FOR SELECT
  USING (is_landlord());
-- Owner can resolve/update approval requests
CREATE POLICY "owner can update approval requests"
  ON public.manager_approval_requests FOR UPDATE
  USING (is_landlord());

-- â”€â”€ manager_audit_log â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ALTER TABLE public.manager_audit_log ENABLE ROW LEVEL SECURITY;
-- Staff can insert their own audit entries
CREATE POLICY "staff can insert audit log"
  ON public.manager_audit_log FOR INSERT
  WITH CHECK (actor_id = auth.uid() AND is_staff());
-- Owner can read all audit entries
CREATE POLICY "owner can read audit log"
  ON public.manager_audit_log FOR SELECT
  USING (is_landlord());
-- Manager can read their own entries
CREATE POLICY "manager can read own audit entries"
  ON public.manager_audit_log FOR SELECT
  USING (actor_id = auth.uid());

-- â”€â”€ manager_notes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ALTER TABLE public.manager_notes ENABLE ROW LEVEL SECURITY;
-- Manager can insert notes for assigned properties
CREATE POLICY "manager can insert notes"
  ON public.manager_notes FOR INSERT
  WITH CHECK (
    author_id = auth.uid() AND is_staff() AND
    (property_id IS NULL OR is_manager_for(property_id) OR is_landlord())
  );
-- Staff can read notes on their properties
CREATE POLICY "staff can read notes"
  ON public.manager_notes FOR SELECT
  USING (
    is_landlord() OR
    (author_id = auth.uid()) OR
    (property_id IS NOT NULL AND is_manager_for(property_id))
  );
-- Author can update/delete their own notes
CREATE POLICY "author can update own notes"
  ON public.manager_notes FOR UPDATE
  USING (author_id = auth.uid() AND is_staff());
CREATE POLICY "author can delete own notes"
  ON public.manager_notes FOR DELETE
  USING (author_id = auth.uid() AND is_staff());

-- â”€â”€ Extend existing table policies for managers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

-- properties: manager can read assigned properties
CREATE POLICY "manager can read assigned properties"
  ON public.properties FOR SELECT
  USING (id IN (SELECT my_manager_property_ids()));

-- units: manager can read units in assigned properties
CREATE POLICY "manager can read assigned units"
  ON public.units FOR SELECT
  USING (property_id IN (SELECT my_manager_property_ids()));

-- tenants: manager can read tenants in assigned property units
-- Uses my_manager_unit_ids() (SECURITY DEFINER) to avoid units->tenants->units recursion.
CREATE POLICY "manager can read assigned tenants"
  ON public.tenants FOR SELECT
  USING (unit_id IN (SELECT my_manager_unit_ids()));

-- leases: manager can read leases in assigned properties
CREATE POLICY "manager can read assigned leases"
  ON public.leases FOR SELECT
  USING (
    unit_id IN (
      SELECT u.id FROM units u
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

-- maintenance_requests: manager can read and update (not create for self) in assigned properties
CREATE POLICY "manager can read assigned maintenance"
  ON public.maintenance_requests FOR SELECT
  USING (
    unit_id IN (
      SELECT u.id FROM units u
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

CREATE POLICY "manager can update assigned maintenance"
  ON public.maintenance_requests FOR UPDATE
  USING (
    unit_id IN (
      SELECT u.id FROM units u
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

-- messages: manager can read all messages in assigned property threads
-- (messages link to tenants who link to units who link to properties)
CREATE POLICY "manager can read assigned messages"
  ON public.messages FOR SELECT
  USING (
    is_staff() AND (
      is_landlord() OR
      -- tenant-side messages
      (tenant_id IN (
        SELECT t.id FROM tenants t
        JOIN units u ON u.id = t.unit_id
        WHERE u.property_id IN (SELECT my_manager_property_ids())
      ))
    )
  );

-- Manager can send messages (staff member, targeting assigned property tenants)
-- Note: existing INSERT policy "users can insert messages" handles the WITH CHECK;
-- this additional policy is a no-op for managers covered by that policy.
-- We explicitly allow manager-initiated messages via the existing policy.

-- payments: manager can read payments for assigned property tenants (read-only)
CREATE POLICY "manager can read assigned payments"
  ON public.payments FOR SELECT
  USING (
    tenant_id IN (
      SELECT t.id FROM tenants t
      JOIN units u ON u.id = t.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

-- vendors: manager can read vendors for assigned properties
CREATE POLICY "manager can read assigned vendors"
  ON public.vendors FOR SELECT
  USING (
    property_id IN (SELECT my_manager_property_ids()) OR is_landlord()
  );

-- inspections: manager can fully manage inspections for assigned properties
CREATE POLICY "manager can manage assigned inspections"
  ON public.inspections FOR ALL
  USING (
    tenant_id IN (
      SELECT t.id FROM tenants t
      JOIN units u ON u.id = t.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  )
  WITH CHECK (
    tenant_id IN (
      SELECT t.id FROM tenants t
      JOIN units u ON u.id = t.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

-- maintenance_comments: manager can read and insert comments on assigned maintenance
CREATE POLICY "manager can read assigned maintenance comments"
  ON public.maintenance_comments FOR SELECT
  USING (
    request_id IN (
      SELECT mr.id FROM maintenance_requests mr
      JOIN units u ON u.id = mr.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

CREATE POLICY "manager can insert maintenance comments"
  ON public.maintenance_comments FOR INSERT
  WITH CHECK (
    author_id = auth.uid() AND is_staff() AND
    request_id IN (
      SELECT mr.id FROM maintenance_requests mr
      JOIN units u ON u.id = mr.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

-- bulletins: manager can manage bulletins for assigned properties
CREATE POLICY "manager can manage assigned bulletins"
  ON public.bulletins FOR ALL
  USING (
    property_id IN (SELECT my_manager_property_ids())
  )
  WITH CHECK (
    property_id IN (SELECT my_manager_property_ids())
  );

-- ============================================================
-- PART 4: Grants
-- ============================================================
GRANT SELECT, INSERT ON public.manager_invitations TO authenticated;
GRANT UPDATE (status, accepted_at, accepted_by) ON public.manager_invitations TO authenticated;
GRANT SELECT ON public.manager_property_assignments TO authenticated;
GRANT INSERT, DELETE ON public.manager_property_assignments TO authenticated;
GRANT SELECT, INSERT ON public.manager_approval_requests TO authenticated;
GRANT UPDATE (status, resolved_by, resolved_at, resolution_note) ON public.manager_approval_requests TO authenticated;
GRANT SELECT, INSERT ON public.manager_audit_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.manager_notes TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_manager_property_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_manager_for(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated;

-- ============================================================
-- PART 5: Postconditions
-- ============================================================
DO $$
DECLARE v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name IN (
    'manager_invitations','manager_property_assignments',
    'manager_approval_requests','manager_audit_log','manager_notes'
  );
  IF v_n <> 5 THEN RAISE EXCEPTION 'Manager workspace: expected 5 new tables, found %', v_n; END IF;

  IF to_regprocedure('public.is_manager_for(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Manager workspace: is_manager_for(uuid) not created';
  END IF;
  IF to_regprocedure('public.my_manager_property_ids()') IS NULL THEN
    RAISE EXCEPTION 'Manager workspace: my_manager_property_ids() not created';
  END IF;
END $$;

COMMIT;

