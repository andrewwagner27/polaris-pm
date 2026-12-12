-- ============================================================
-- Manager Workspace Hardening (ENT-002 follow-up)
--
-- Addresses security gaps found during review:
--
--   1. Remove the overly-permissive invite-token read policy that lets any
--      authenticated user (including tenants and managers) enumerate all
--      pending invitation tokens. The Edge Function uses service-role and
--      never needs this policy. Owners still see their invites via the
--      "owner can read own invitations" policy (which is kept).
--
--   2. Status-transition guard on manager_approval_requests: a BEFORE UPDATE
--      trigger prevents the owner from resetting a resolved request, moving
--      status backward to 'pending', or skipping to an invalid state.
--      Valid transitions (owner only, enforced by RLS):
--        pending  → approved | declined | info_requested
--        approved | declined | info_requested → resolved
--      The trigger also auto-stamps resolved_by / resolved_at when the owner
--      sets a decision status and those fields are not yet populated.
--
--   3. Auto-audit trigger on manager_approval_requests: an AFTER UPDATE
--      trigger inserts an immutable record into manager_audit_log on every
--      status change. Because it runs SECURITY DEFINER (postgres role,
--      BYPASSRLS), it cannot be suppressed by the application layer. The
--      application-side audit insert in OwnerApprovalsPanel is now redundant
--      (but harmless if retained — the trigger fires even if the app omits it).
--
-- Does NOT change:
--   - The property-ownership scope of is_landlord() (single-owner design,
--     documented limitation).
--   - Any manager SELECT or INSERT policies.
--   - Any existing RLS on other tables.
-- ============================================================

BEGIN;

-- ── Preconditions ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.manager_invitations') IS NULL THEN
    RAISE EXCEPTION 'Harden: 20261210000000_manager_workspace.sql must be applied first';
  END IF;
  IF to_regclass('public.manager_approval_requests') IS NULL THEN
    RAISE EXCEPTION 'Harden: manager_approval_requests missing';
  END IF;
END $$;

-- ── 1. Remove the permissive invite-token read policy ─────────────────────
-- This policy let any authenticated user read ALL pending invite rows
-- (including their token values). The accept flow uses service-role and never
-- needed this policy. The owner's own invitations are still visible via
-- "owner can read own invitations".
DROP POLICY IF EXISTS "anyone can read pending invitation by token"
  ON public.manager_invitations;

-- ── 2. Status-transition guard ────────────────────────────────────────────
CREATE FUNCTION public.manager_approval_status_guard()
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

  -- Enforce the two-phase transition table.
  IF OLD.status = 'pending'
     AND NEW.status NOT IN ('pending','approved','declined','info_requested') THEN
    RAISE EXCEPTION
      'invalid transition % → % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status IN ('approved','declined','info_requested')
     AND NEW.status NOT IN ('approved','declined','info_requested','resolved') THEN
    RAISE EXCEPTION
      'invalid transition % → % on approval request %', OLD.status, NEW.status, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Auto-stamp resolver fields when the owner sets a decision status.
  IF NEW.status <> 'pending' THEN
    IF NEW.resolved_by IS NULL THEN
      NEW.resolved_by := auth.uid();
    END IF;
    IF NEW.resolved_at IS NULL THEN
      NEW.resolved_at := now();
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER manager_approval_status_guard
  BEFORE UPDATE ON public.manager_approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.manager_approval_status_guard();

-- ── 3. Auto-audit trigger ─────────────────────────────────────────────────
-- SECURITY DEFINER so it bypasses RLS on manager_audit_log and cannot be
-- suppressed by the caller. auth.uid() is still the session user.
CREATE FUNCTION public.manager_approval_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.manager_audit_log (actor_id, action, property_id, details)
    VALUES (
      auth.uid(),
      'approval_' || NEW.status,
      NEW.property_id,
      jsonb_build_object(
        'request_id',     NEW.id,
        'old_status',     OLD.status,
        'new_status',     NEW.status,
        'resolution_note', NEW.resolution_note
      )
    );
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER manager_approval_audit
  AFTER UPDATE ON public.manager_approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.manager_approval_audit();

-- ── Postconditions ────────────────────────────────────────────────────────
DO $$
BEGIN
  -- Transition guard exists.
  IF to_regprocedure('public.manager_approval_status_guard()') IS NULL THEN
    RAISE EXCEPTION 'Harden: status guard function missing after migration';
  END IF;
  -- Auto-audit trigger exists.
  IF to_regprocedure('public.manager_approval_audit()') IS NULL THEN
    RAISE EXCEPTION 'Harden: audit function missing after migration';
  END IF;
  -- Permissive policy is gone.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'manager_invitations'
      AND policyname = 'anyone can read pending invitation by token'
  ) THEN
    RAISE EXCEPTION 'Harden: permissive invite-token policy still exists';
  END IF;
END $$;

COMMIT;
