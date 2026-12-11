-- ============================================================
-- Approval requests: manager response thread
--
-- Adds manager_response / manager_responded_at so the owner
-- can approve or decline after requesting more information,
-- without resetting the status back to 'pending'.
--
-- Also relaxes the status guard to allow owner to approve/decline
-- directly from info_requested when a manager_response is present.
-- ============================================================

BEGIN;

-- Part 1: new columns
ALTER TABLE public.manager_approval_requests
  ADD COLUMN IF NOT EXISTS manager_response      text,
  ADD COLUMN IF NOT EXISTS manager_responded_at  timestamp with time zone;

-- Part 2: manager may update their own request to add a response
-- (the existing RLS only grants INSERT; we need UPDATE for submitted_by = auth.uid())
DROP POLICY IF EXISTS "manager can update own response" ON public.manager_approval_requests;
CREATE POLICY "manager can update own response"
  ON public.manager_approval_requests FOR UPDATE
  USING (submitted_by = auth.uid() AND is_manager_for(property_id))
  WITH CHECK (submitted_by = auth.uid() AND is_manager_for(property_id));

-- Part 3: expose manager_response in manager select (already covered by existing SELECT policy)

-- Part 4: update status guard to allow info_requested → approved/declined
CREATE OR REPLACE FUNCTION public.manager_approval_status_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Once resolved, no further changes allowed.
  IF OLD.status = 'resolved' THEN
    RAISE EXCEPTION
      'approval request % is already resolved and cannot be changed', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Resetting to pending is never allowed.
  IF NEW.status = 'pending' AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION
      'approval request % cannot be reset to ''pending''', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- From pending: owner can approve, decline, or request info.
  IF OLD.status = 'pending'
     AND NEW.status NOT IN ('pending','approved','declined','info_requested') THEN
    RAISE EXCEPTION
      'invalid transition % → % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- From info_requested: owner can approve or decline (after manager responds),
  -- or mark resolved; no other transitions.
  IF OLD.status = 'info_requested'
     AND NEW.status NOT IN ('approved','declined','resolved','info_requested') THEN
    RAISE EXCEPTION
      'invalid transition % → % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- From approved/declined: can only move to resolved.
  IF OLD.status IN ('approved','declined')
     AND NEW.status NOT IN ('approved','declined','resolved') THEN
    RAISE EXCEPTION
      'invalid transition % → % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Auto-stamp resolver fields when the owner sets a decision status.
  IF NEW.status NOT IN ('pending','info_requested') THEN
    IF NEW.resolved_by IS NULL THEN
      NEW.resolved_by := auth.uid();
    END IF;
    IF NEW.resolved_at IS NULL THEN
      NEW.resolved_at := now();
    END IF;
  END IF;

  RETURN NEW;
END $$;

-- Part 5: column-level guard trigger so managers cannot change status/resolution fields
-- (RLS alone cannot restrict to specific columns)
CREATE OR REPLACE FUNCTION public.manager_approval_response_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NOT is_landlord() THEN
    IF NEW.status <> OLD.status OR
       NEW.resolution_note IS DISTINCT FROM OLD.resolution_note OR
       NEW.resolved_by IS DISTINCT FROM OLD.resolved_by OR
       NEW.resolved_at IS DISTINCT FROM OLD.resolved_at THEN
      RAISE EXCEPTION 'managers may only update manager_response and manager_responded_at'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.submitted_by <> auth.uid() OR NOT is_manager_for(NEW.property_id) THEN
      RAISE EXCEPTION 'not authorised to update this approval request'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS manager_approval_response_guard ON public.manager_approval_requests;
CREATE TRIGGER manager_approval_response_guard
  BEFORE UPDATE ON public.manager_approval_requests
  FOR EACH ROW EXECUTE FUNCTION manager_approval_response_guard();

-- Part 6: Property-ownership helper (SECURITY DEFINER to read auth.users)
-- Used to tighten assignment and approval RLS so a landlord can only act on their own properties.
CREATE OR REPLACE FUNCTION public.i_own_property(p_property_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, auth AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.properties p
    JOIN auth.users u ON u.email = p.owner_email
    WHERE p.id = p_property_id
      AND u.id = auth.uid()
  );
$$;
GRANT EXECUTE ON FUNCTION public.i_own_property(uuid) TO authenticated;

-- Tighten manager_property_assignments INSERT/DELETE to property owner only
DROP POLICY IF EXISTS "owner can insert assignments" ON public.manager_property_assignments;
CREATE POLICY "owner can insert assignments" ON public.manager_property_assignments FOR INSERT
  WITH CHECK (is_landlord() AND assigned_by = auth.uid() AND i_own_property(property_id));

DROP POLICY IF EXISTS "owner can delete assignments" ON public.manager_property_assignments;
CREATE POLICY "owner can delete assignments" ON public.manager_property_assignments FOR DELETE
  USING (is_landlord() AND i_own_property(property_id));

-- Tighten manager_approval_requests UPDATE to property owner only
DROP POLICY IF EXISTS "owner can update approval requests" ON public.manager_approval_requests;
CREATE POLICY "owner can update approval requests" ON public.manager_approval_requests FOR UPDATE
  USING (is_landlord() AND i_own_property(property_id))
  WITH CHECK (is_landlord() AND i_own_property(property_id));

-- Part 8: SECURITY DEFINER function so owners can revoke a manager's role
-- (profile rows have id = auth.uid() RLS; this bypasses it safely)
CREATE OR REPLACE FUNCTION public.revoke_manager_role(p_manager_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_landlord() THEN
    RAISE EXCEPTION 'Only landlords can revoke manager roles'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE profiles SET role = 'tenant' WHERE id = p_manager_user_id AND role = 'manager';
  DELETE FROM manager_property_assignments WHERE manager_user_id = p_manager_user_id;
  UPDATE manager_invitations SET status = 'revoked'
    WHERE accepted_by = p_manager_user_id AND status = 'accepted';
  INSERT INTO manager_audit_log (action, actor_id, target_user_id, details)
    VALUES ('manager_role_revoked', auth.uid(), p_manager_user_id, '{}'::jsonb);
END $$;

GRANT EXECUTE ON FUNCTION public.revoke_manager_role(uuid) TO authenticated;

COMMIT;
