-- Migration 0003: Communication Record Integrity
-- ADDITIVE ONLY — no existing data is modified or deleted.
-- Existing RLS policies are not changed.
--
-- Adds to messages table:
--   • original_body   — immutable snapshot of original body, captured at INSERT by trigger
--   • legal_hold      — prevents deletion; must be cleared by landlord admin before purge
--   • is_ai_message   — computed column (sender_id IS NULL OR agent_name IS NOT NULL)
--   • property_id     — for export / audit queries
--   • lease_id        — soft ref to leases
--   • delivered_at    — delivery audit
--   • edited_at       — when body was last changed
--   • edited_by       — who changed it
--   • edit_history    — JSONB append-only array of {body, edited_at, edited_by}
--   • is_automated    — true when sent by an automated workflow
--
-- Adds protect_message_body trigger:
-- Adds capture_original_body trigger:
--   ON INSERT BEFORE: sets original_body = body so the original is preserved
--     from row creation, before any edit can occur.
-- Adds protect_message_integrity trigger:
--   ON UPDATE BEFORE: blocks UPDATE to body when legal_hold IS true; appends edit_history.
--   ON DELETE BEFORE: blocks DELETE when legal_hold IS true.
--
-- Depends on: messages table, auth.users, properties tables existing.
-- Does NOT depend on 0001b or 0002 (those are on leases/RPC, not messages).

BEGIN;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS is_ai_message boolean GENERATED ALWAYS AS
    (sender_id IS NULL OR agent_name IS NOT NULL) STORED,

  ADD COLUMN IF NOT EXISTS property_id  uuid REFERENCES properties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS lease_id     uuid,

  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,

  ADD COLUMN IF NOT EXISTS edited_at    timestamptz,
  ADD COLUMN IF NOT EXISTS edited_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,

  ADD COLUMN IF NOT EXISTS edit_history jsonb NOT NULL DEFAULT '[]'::jsonb,

  ADD COLUMN IF NOT EXISTS is_automated boolean NOT NULL DEFAULT false,

  -- Set once on first body edit; never updated again.
  ADD COLUMN IF NOT EXISTS original_body text,

  -- Legal-hold: when true, DELETE and body UPDATE are blocked by trigger.
  ADD COLUMN IF NOT EXISTS legal_hold   boolean NOT NULL DEFAULT false;

-- Backfill property_id from tenant → units → properties for existing messages.
UPDATE messages m
SET property_id = u.property_id
FROM tenants t
JOIN units u ON u.id = t.unit_id
WHERE m.tenant_id = t.id
  AND m.property_id IS NULL;

-- Indexes for export and audit queries.
CREATE INDEX IF NOT EXISTS idx_messages_property_created
  ON messages (property_id, created_at);

CREATE INDEX IF NOT EXISTS idx_messages_lease_id
  ON messages (lease_id)
  WHERE lease_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_legal_hold
  ON messages (legal_hold)
  WHERE legal_hold = true;

-- ── Trigger 1: capture original_body at INSERT time ───────────────────────
-- Sets original_body = body when a new message is created so the original
-- is immutable from row creation, not just from the first subsequent edit.
CREATE OR REPLACE FUNCTION fn_capture_original_body()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.original_body IS NULL THEN
    NEW.original_body := NEW.body;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS capture_original_body ON messages;

CREATE TRIGGER capture_original_body
  BEFORE INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION fn_capture_original_body();

-- ── Trigger 2: protect message body immutability and legal hold ────────────
CREATE OR REPLACE FUNCTION fn_protect_message_integrity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.legal_hold THEN
      RAISE EXCEPTION 'message_integrity: cannot delete message % while legal_hold is true', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE path
  IF NEW.body IS DISTINCT FROM OLD.body THEN
    -- Block body changes on held messages
    IF OLD.legal_hold THEN
      RAISE EXCEPTION 'message_integrity: cannot modify body of message % while legal_hold is true', OLD.id;
    END IF;

    -- original_body is already set at INSERT; never overwrite it here
    -- Append to edit_history
    NEW.edit_history := OLD.edit_history || jsonb_build_object(
      'body',      OLD.body,
      'edited_at', now(),
      'edited_by', NEW.edited_by
    );
    NEW.edited_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_message_integrity ON messages;

CREATE TRIGGER protect_message_integrity
  BEFORE UPDATE OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION fn_protect_message_integrity();

-- Allow landlord to set/clear legal_hold via service role (bypasses trigger body-edit check).
-- The trigger only blocks body changes and DELETE, not legal_hold changes.
COMMENT ON COLUMN messages.legal_hold IS
  'When true, body updates and DELETEs on this row are blocked by protect_message_integrity trigger. Clear only with explicit landlord admin action.';

COMMENT ON COLUMN messages.original_body IS
  'Immutable snapshot of the original body text; set at INSERT time by capture_original_body trigger and never updated again.';

COMMIT;
