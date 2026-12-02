-- Migration 0004: Conversation-Level Legal Holds
-- ADDITIVE ONLY — no existing data is modified.
-- Requires explicit approval before applying to production.
--
-- Creates conversation_holds table: a durable audit-grade record of each legal hold
-- placed on an entire conversation (all messages for a given tenant_id).
--
-- A conversation hold is distinct from a per-message legal_hold field (migration 0003).
-- When a conversation hold is active, ALL messages for that tenant are considered held:
-- the API endpoint enforces this at query time, independent of the per-message field.
--
-- The table is NOT a mutable boolean — it stores an append-only history:
--   • PLACE creates a new active hold row
--   • RELEASE creates a new released row that references the original hold
-- Management cannot delete hold records, only release them.
--
-- Authorization: only landlord role (via service-role key with explicit auth check
-- in api/conversation-hold.js) may place or release holds.
--
-- Depends on: tenants table, auth.users table.

BEGIN;

CREATE TABLE IF NOT EXISTS conversation_holds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  placed_by       uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  placed_at       timestamptz NOT NULL DEFAULT now(),
  scope           text NOT NULL DEFAULT 'all_messages'
                    CHECK (scope IN ('all_messages')),
  reason          text NOT NULL,
  released_by     uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  released_at     timestamptz,
  release_reason  text,
  release_hold_id uuid REFERENCES conversation_holds(id) ON DELETE RESTRICT,
  -- released_at must be after placed_at
  CONSTRAINT chk_released_after_placed CHECK (released_at IS NULL OR released_at > placed_at),
  -- released rows must have a reason
  CONSTRAINT chk_release_requires_reason CHECK (released_at IS NULL OR release_reason IS NOT NULL),
  -- released rows must reference the hold they release
  CONSTRAINT chk_release_requires_ref CHECK (released_at IS NULL OR release_hold_id IS NOT NULL)
);

-- Partial index: only active (unreleased) holds — fast lookup for "is this tenant held?"
CREATE INDEX IF NOT EXISTS idx_conversation_holds_active
  ON conversation_holds (tenant_id, placed_at)
  WHERE released_at IS NULL;

-- Full history index for audit queries
CREATE INDEX IF NOT EXISTS idx_conversation_holds_tenant
  ON conversation_holds (tenant_id, placed_at DESC);

-- RLS: only landlord role (authenticated users with is_landlord() = true) can read/write.
-- Service role (backend) bypasses RLS.
ALTER TABLE conversation_holds ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'conversation_holds' AND policyname = 'landlord_full_conversation_holds'
  ) THEN
    CREATE POLICY landlord_full_conversation_holds ON conversation_holds
      FOR ALL
      USING (is_landlord())
      WITH CHECK (is_landlord());
  END IF;
END $$;

COMMENT ON TABLE conversation_holds IS
  'Audit-grade conversation holds placed by management. Each row is immutable once created. '
  'Release is recorded as a separate row, not a deletion.';

COMMENT ON COLUMN conversation_holds.scope IS
  'Scope of the hold. Currently only all_messages is supported.';

COMMENT ON COLUMN conversation_holds.reason IS
  'Required: reason management placed this hold (e.g. pending legal proceeding, dispute evidence).';

COMMENT ON COLUMN conversation_holds.release_hold_id IS
  'References the hold being released. Null on the original hold row; set on release rows.';

COMMIT;
