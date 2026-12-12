-- ============================================================
-- Fix: Manager message INSERT policy
--
-- The existing "users can insert messages" policy (WITH CHECK) only permits:
--   1. Landlords (is_landlord() = true)
--   2. Tenants authenticated as themselves (tenants.user_id = auth.uid())
--
-- Managers (role='manager') are excluded from both paths, so their
-- ManagerMessages.jsx insertions are silently rejected.
--
-- This migration adds an explicit INSERT policy for managers: they may
-- send messages to tenants in their assigned properties only.
--
-- Precondition: 20261210000000_manager_workspace.sql must be applied first.
-- ============================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.manager_property_assignments') IS NULL THEN
    RAISE EXCEPTION 'Manager message insert fix: manager_workspace migration must be applied first';
  END IF;
END $$;

CREATE POLICY "manager can send messages to assigned tenants"
  ON public.messages FOR INSERT
  WITH CHECK (
    -- Caller is a manager
    (SELECT raw_user_meta_data->>'role' FROM auth.users WHERE id = auth.uid()) = 'manager'
    AND is_staff()
    AND auth.uid() = sender_id
    -- Target tenant must be in an assigned property
    AND tenant_id IN (
      SELECT t.id FROM tenants t
      JOIN units u ON u.id = t.unit_id
      WHERE u.property_id IN (SELECT my_manager_property_ids())
    )
  );

COMMIT;
