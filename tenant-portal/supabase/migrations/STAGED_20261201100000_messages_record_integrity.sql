-- STAGED: Communication record integrity migration.
-- Review and rename (remove "STAGED_" prefix) before applying.
-- This migration adds columns to enforce WS3C requirements:
-- unique IDs (already uuid), UTC timestamps (already created_at),
-- sender identity/role, AI vs. human authorship, property/unit/lease
-- associations, delivery/read status, edit audit, automated action flag.
--
-- ADDITIVE ONLY — no existing data is modified or deleted.
-- Existing RLS policies are not changed by this migration.

BEGIN;

ALTER TABLE messages
  -- AI-authorship flag: true when sender_id IS NULL or agent_name IS NOT NULL.
  -- Stored explicitly so queries and exports don't need to repeat the logic.
  ADD COLUMN IF NOT EXISTS is_ai_message boolean GENERATED ALWAYS AS
    (sender_id IS NULL OR agent_name IS NOT NULL) STORED,

  -- Property / unit / lease association for export and audit queries.
  ADD COLUMN IF NOT EXISTS property_id  uuid REFERENCES properties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lease_id     uuid,  -- soft ref; leases table added in lease_financial_boundary

  -- Delivery / read audit trail.
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,

  -- Edit audit: when the body was last changed and who changed it.
  ADD COLUMN IF NOT EXISTS edited_at    timestamptz,
  ADD COLUMN IF NOT EXISTS edited_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,

  -- JSON array of previous body values: [{body, edited_at, edited_by}].
  -- Append-only by application logic; never truncated.
  ADD COLUMN IF NOT EXISTS edit_history jsonb NOT NULL DEFAULT '[]'::jsonb,

  -- Flag for messages sent by an automated workflow (e.g. payment confirmation,
  -- lease renewal reminder) rather than by a human or AI assistant.
  ADD COLUMN IF NOT EXISTS is_automated boolean NOT NULL DEFAULT false;

-- Backfill property_id from tenant → units → properties for existing messages
-- that have a tenant_id but no property_id.
-- (Safe: only sets NULL rows; existing non-NULL values are untouched.)
UPDATE messages m
SET property_id = u.property_id
FROM tenants t
JOIN units u ON u.id = t.unit_id
WHERE m.tenant_id = t.id
  AND m.property_id IS NULL;

-- Index for landlord-scoped export queries.
CREATE INDEX IF NOT EXISTS idx_messages_property_created
  ON messages (property_id, created_at);

CREATE INDEX IF NOT EXISTS idx_messages_lease_id
  ON messages (lease_id)
  WHERE lease_id IS NOT NULL;

COMMIT;
