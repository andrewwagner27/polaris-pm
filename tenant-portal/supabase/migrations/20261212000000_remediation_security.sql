-- =============================================================================
-- Remediation: manager security fixes (2026-12-12)
--
-- Addresses 4 security issues found during pre-release review:
--
--  ISSUE-2  revoke_manager_role() lacked ownership scope: any landlord could
--           revoke any manager, including those belonging to other owners.
--           Fixed to scope deletions and invitation revocations to the caller's
--           own properties. Role is demoted only when no assignments remain
--           from any owner.
--
--  ISSUE-3  manager_approval_response_guard() enforced a narrow blocklist
--           instead of a strict allowlist. Managers could silently change
--           property_id, title, description, amount, etc. Also:
--           - manager responses accepted regardless of status (not just info_requested)
--           - manager could supply a client-side manager_responded_at timestamp
--           - approvedâ†’declined and declinedâ†’approved transitions were not blocked
--           Fixed all four sub-issues.
--
--  ISSUE-4  Manager message INSERT policy used auth.users.raw_user_meta_data
--           (user-editable) to verify the manager role. Any user could claim
--           manager privileges by editing their own metadata.
--           Fixed to use profiles.role (server-controlled) instead.
--           Added recipient_id scope constraint to prevent cross-tenant reach.
--
--  ISSUE-5  Added resolve_owner_id_by_email() helper so send-sms/index.ts can
--           use a targeted RPC instead of auth.admin.listUsers() (O(n) scan).
--           Column grants for manager_response / manager_responded_at added.
-- =============================================================================

BEGIN;

-- â”€â”€ Preconditions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
DO $$
BEGIN
  IF to_regclass('public.manager_property_assignments') IS NULL THEN
    RAISE EXCEPTION 'Remediation: manager_workspace migration must be applied first';
  END IF;
  IF to_regprocedure('public.revoke_manager_role(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Remediation: revoke_manager_role() missing (run 20261210000002)';
  END IF;
END $$;

-- =============================================================================
-- ISSUE-2: Scoped revoke_manager_role()
-- =============================================================================
--
-- New behaviour:
--   1. Caller must be a landlord who owns at least one of the manager's assignments.
--   2. Removes ONLY assignments where the caller owns the property.
--   3. Revokes ONLY invitations that the caller sent (invited_by = auth.uid()).
--   4. Demotes role to 'tenant' only when ZERO assignments remain (from any owner).
--   5. Writes an audit-log entry scoped to the caller.
--   6. Idempotent: safe to call when the manager has already been partially revoked.

CREATE OR REPLACE FUNCTION public.revoke_manager_role(p_manager_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller       uuid := auth.uid();
  v_owns_some    boolean;
  v_remaining    int;
BEGIN
  -- Caller must be a landlord.
  IF NOT is_landlord() THEN
    RAISE EXCEPTION 'Only landlords can revoke manager roles'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Caller must own at least one of this manager's current assignments.
  SELECT EXISTS (
    SELECT 1
    FROM manager_property_assignments mpa
    WHERE mpa.manager_user_id = p_manager_user_id
      AND i_own_property(mpa.property_id)
  ) INTO v_owns_some;

  IF NOT v_owns_some THEN
    -- Allow idempotent no-op: if the caller previously revoked this manager
    -- (audit log entry exists), return silently rather than raising.
    IF EXISTS (
      SELECT 1 FROM manager_audit_log
      WHERE actor_id = v_caller
        AND target_user_id = p_manager_user_id
        AND action = 'manager_role_revoked'
    ) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'You do not own any properties assigned to this manager'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Remove only the caller's assignments.
  DELETE FROM manager_property_assignments
  WHERE manager_user_id = p_manager_user_id
    AND i_own_property(property_id);

  -- Revoke only invitations that the caller sent.
  UPDATE manager_invitations
  SET status = 'revoked'
  WHERE accepted_by = p_manager_user_id
    AND invited_by  = v_caller
    AND status      = 'accepted';

  -- Demote role only when no other owner's assignments remain.
  SELECT count(*) INTO v_remaining
  FROM manager_property_assignments
  WHERE manager_user_id = p_manager_user_id;

  IF v_remaining = 0 THEN
    UPDATE profiles
    SET role = 'tenant'
    WHERE id = p_manager_user_id AND role = 'manager';
  END IF;

  -- Audit: record who revoked what (even when already demoted â€” idempotent).
  INSERT INTO manager_audit_log (action, actor_id, target_user_id, details)
  VALUES (
    'manager_role_revoked',
    v_caller,
    p_manager_user_id,
    jsonb_build_object(
      'remaining_assignments', v_remaining,
      'role_demoted',          v_remaining = 0
    )
  );
END $$;

GRANT EXECUTE ON FUNCTION public.revoke_manager_role(uuid) TO authenticated;

-- =============================================================================
-- ISSUE-3a: Strict field-allowlist in manager_approval_response_guard()
--           + require info_requested status
--           + server-generated timestamp
-- =============================================================================
--
-- A manager update MAY only differ from OLD in: manager_response, manager_responded_at.
-- All other columns must remain identical to OLD values.
-- Response is only accepted when OLD.status = 'info_requested'.
-- manager_responded_at is always overwritten by now() (server time, not caller-supplied).

CREATE OR REPLACE FUNCTION public.manager_approval_response_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Service-role / unauthenticated internal writes pass through.
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;

  IF NOT is_landlord() THEN
    -- â”€â”€ Strict allowlist: only manager_response and manager_responded_at may change â”€â”€
    IF NEW.id                        IS DISTINCT FROM OLD.id                        OR
       NEW.property_id               IS DISTINCT FROM OLD.property_id               OR
       NEW.submitted_by              IS DISTINCT FROM OLD.submitted_by              OR
       NEW.kind                      IS DISTINCT FROM OLD.kind                      OR
       NEW.title                     IS DISTINCT FROM OLD.title                     OR
       NEW.description               IS DISTINCT FROM OLD.description               OR
       NEW.recommendation            IS DISTINCT FROM OLD.recommendation            OR
       NEW.amount_cents              IS DISTINCT FROM OLD.amount_cents              OR
       NEW.due_date                  IS DISTINCT FROM OLD.due_date                  OR
       NEW.maintenance_request_id    IS DISTINCT FROM OLD.maintenance_request_id    OR
       NEW.tenant_id                 IS DISTINCT FROM OLD.tenant_id                 OR
       NEW.status                    IS DISTINCT FROM OLD.status                    OR
       NEW.resolved_by               IS DISTINCT FROM OLD.resolved_by               OR
       NEW.resolved_at               IS DISTINCT FROM OLD.resolved_at               OR
       NEW.resolution_note           IS DISTINCT FROM OLD.resolution_note
    THEN
      RAISE EXCEPTION 'managers may only update manager_response and manager_responded_at'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- â”€â”€ Require status = 'info_requested' before accepting a response â”€â”€
    IF OLD.status <> 'info_requested' THEN
      RAISE EXCEPTION 'manager response only accepted when status is info_requested (current: %)', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;

    -- â”€â”€ Verify the manager owns this request â”€â”€
    IF NEW.submitted_by <> auth.uid() OR NOT is_manager_for(NEW.property_id) THEN
      RAISE EXCEPTION 'not authorised to update this approval request'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- â”€â”€ Force server-side timestamp (ignore caller-supplied value) â”€â”€
    NEW.manager_responded_at := now();
  END IF;

  RETURN NEW;
END $$;

-- Trigger already exists (created in 20261210000002); CREATE OR REPLACE updates the function.

-- =============================================================================
-- ISSUE-3b: Block approvedâ†’declined and declinedâ†’approved in status guard
-- =============================================================================
--
-- Migration 20261210000002 introduced a CREATE OR REPLACE of the status guard.
-- That guard's final case checked:
--   OLD IN ('approved','declined') AND NEW NOT IN ('approved','declined','resolved')
-- which allows approvedâ†’declined. Fix: require NEW = OLD or 'resolved'.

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
      'invalid transition % â†’ % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- From info_requested: owner can approve, decline, or resolve.
  IF OLD.status = 'info_requested'
     AND NEW.status NOT IN ('approved','declined','resolved','info_requested') THEN
    RAISE EXCEPTION
      'invalid transition % â†’ % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- From approved/declined: ONLY â†’ resolved (not to each other).
  IF OLD.status IN ('approved','declined')
     AND NEW.status NOT IN (OLD.status, 'resolved') THEN
    RAISE EXCEPTION
      'invalid transition % â†’ % on approval request %', OLD.status, NEW.status, OLD.id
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

-- Triggers already exist on the table; functions updated above re-attach automatically.

-- Column grants for the new manager_response / manager_responded_at columns
-- (migration 20261210000002 added the columns but not the GRANT).
GRANT UPDATE (manager_response, manager_responded_at)
  ON public.manager_approval_requests TO authenticated;

-- =============================================================================
-- ISSUE-4: Replace raw_user_meta_data role check with profiles.role
-- =============================================================================
--
-- Drop the old policy that relied on user-editable JWT metadata and replace it
-- with one that reads from profiles (server-controlled, not user-editable).
-- Also constrains recipient_id to prevent managers reaching arbitrary users:
-- recipient must be the same user_id as the target tenant.

DROP POLICY IF EXISTS "manager can send messages to assigned tenants"
  ON public.messages;

CREATE POLICY "manager can send messages to assigned tenants"
  ON public.messages FOR INSERT
  WITH CHECK (
    -- Caller is a manager according to the server-controlled profiles table.
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'manager')
    AND is_staff()
    AND sender_id = auth.uid()
    -- Target tenant must be in an assigned property.
    AND tenant_id IN (
      SELECT t.id FROM tenants t
      JOIN units u ON u.id = t.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
    -- recipient_id must match the target tenant's linked user account,
    -- preventing cross-tenant reach via crafted recipient_id values.
    AND (
      recipient_id = tenant_id
      OR recipient_id IN (
        SELECT t.user_id FROM tenants t
        WHERE t.id = tenant_id AND t.user_id IS NOT NULL
      )
    )
  );

-- =============================================================================
-- ISSUE-5 (helper): targeted owner-ID lookup for send-sms Edge Function
-- =============================================================================
--
-- Replaces auth.admin.listUsers() O(n) scan. The Edge Function calls this via
-- service-role RPC to get the owner's user ID from their email address.
-- SECURITY DEFINER so it can query auth.users safely.

CREATE OR REPLACE FUNCTION public.resolve_owner_id_by_email(p_email text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth AS $$
  SELECT u.id
  FROM auth.users u
  WHERE u.email = lower(trim(p_email))
  LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.resolve_owner_id_by_email(text) TO service_role;

-- Helper: used by send-sms Edge Function to verify a manager is authorized
-- to send SMS to the given tenant (tenant must be in an assigned property).
CREATE OR REPLACE FUNCTION public.is_manager_for_tenant(p_manager_id uuid, p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM tenants t
    JOIN units u ON u.id = t.unit_id
    JOIN manager_property_assignments mpa
      ON mpa.property_id = u.property_id
     AND mpa.manager_user_id = p_manager_id
    JOIN profiles pr ON pr.id = p_manager_id AND pr.role = 'manager'
    WHERE t.id = p_tenant_id
  );
$$;
GRANT EXECUTE ON FUNCTION public.is_manager_for_tenant(uuid, uuid) TO service_role;

-- =============================================================================
-- Postconditions
-- =============================================================================
DO $$
BEGIN
  IF to_regprocedure('public.revoke_manager_role(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Remediation: revoke_manager_role() missing';
  END IF;
  IF to_regprocedure('public.resolve_owner_id_by_email(text)') IS NULL THEN
    RAISE EXCEPTION 'Remediation: resolve_owner_id_by_email() missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'messages'
      AND policyname = 'manager can send messages to assigned tenants'
  ) THEN
    RAISE EXCEPTION 'Remediation: manager message policy missing';
  END IF;
END $$;

COMMIT;

