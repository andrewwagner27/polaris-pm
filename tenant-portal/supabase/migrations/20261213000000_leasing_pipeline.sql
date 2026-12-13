-- Leasing pipeline: tracks prospects from vacancy through move-in.
-- Integrates with ShowMojo via the showmojo-webhook Edge Function.

-- ── ShowMojo listing → Modus unit mapping ────────────────────────────────────
-- Allows the webhook to match an incoming showmojo_listing_id to a unit.
ALTER TABLE units ADD COLUMN IF NOT EXISTS showmojo_listing_id text UNIQUE;
CREATE INDEX IF NOT EXISTS units_showmojo_listing_id_idx ON units (showmojo_listing_id)
  WHERE showmojo_listing_id IS NOT NULL;

-- ── leasing_pipeline ─────────────────────────────────────────────────────────
CREATE TYPE leasing_stage AS ENUM (
  'vacancy',
  'inquiry',
  'showing_scheduled',
  'showing_completed',
  'application_received',
  'screening',
  'approved',
  'lease_sent',
  'move_in'
);

CREATE TABLE leasing_pipeline (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_name    text          NOT NULL,
  email            text,
  phone            text,
  -- unit_id may be NULL when ShowMojo listing is not yet mapped to a Modus unit.
  unit_id          uuid          REFERENCES units(id) ON DELETE SET NULL,
  -- Landlord ownership boundary — always set, even when unit_id is NULL.
  landlord_id      uuid          REFERENCES landlords(id) ON DELETE CASCADE,
  stage            leasing_stage NOT NULL DEFAULT 'inquiry',
  showing_at       timestamptz,
  applied_at       timestamptz,
  approved_at      timestamptz,
  notes            text,
  -- showmojo_lead_id: stable ShowMojo lead identifier; one row per lead.
  showmojo_lead_id text          UNIQUE,
  -- Idempotency: track the most recent ShowMojo event processed for this lead.
  -- Out-of-order events with last_event_at <= stored value are skipped.
  last_event_at    timestamptz,
  -- Exception queue: prospects with no matched Modus unit need manual review.
  needs_review     boolean       NOT NULL DEFAULT false,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now()
);

-- ── RLS ───────────────────────────────────────────────────────────────────────
ALTER TABLE leasing_pipeline ENABLE ROW LEVEL SECURITY;

-- Ownership boundary is landlord_id.
-- Owners see all prospects for their own landlord record.
-- landlords.auth_user_id = auth.uid() is the correct link.
CREATE POLICY "leasing_landlord_all" ON leasing_pipeline
  FOR ALL
  USING (
    landlord_id IN (
      SELECT id FROM landlords WHERE auth_user_id = auth.uid()
    )
  )
  WITH CHECK (
    landlord_id IN (
      SELECT id FROM landlords WHERE auth_user_id = auth.uid()
    )
  );

-- Managers can read leasing records for assigned properties.
-- A prospect is accessible to a manager if the unit belongs to an assigned property,
-- OR if unit_id is NULL but the landlord owns at least one property the manager is
-- assigned to (for review-queue items).
-- properties.owner_email = landlords.email is the correct join (no owner_id column).
CREATE POLICY "leasing_manager_read" ON leasing_pipeline
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM manager_property_assignments mpa
      JOIN units u ON u.property_id = mpa.property_id
      WHERE mpa.manager_user_id = auth.uid()
        AND u.id = leasing_pipeline.unit_id
    )
    OR (
      leasing_pipeline.unit_id IS NULL
      AND EXISTS (
        SELECT 1
        FROM manager_property_assignments mpa
        JOIN properties p ON p.id = mpa.property_id
        JOIN landlords l ON l.email = p.owner_email
        WHERE mpa.manager_user_id = auth.uid()
          AND l.id = leasing_pipeline.landlord_id
      )
    )
  );

CREATE POLICY "leasing_manager_write" ON leasing_pipeline
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1
      FROM manager_property_assignments mpa
      JOIN units u ON u.property_id = mpa.property_id
      WHERE mpa.manager_user_id = auth.uid()
        AND u.id = leasing_pipeline.unit_id
    )
  );

-- ── Indexes ───────────────────────────────────────────────────────────────────
CREATE INDEX ON leasing_pipeline (stage);
CREATE INDEX ON leasing_pipeline (unit_id);
CREATE INDEX ON leasing_pipeline (landlord_id);
CREATE INDEX ON leasing_pipeline (showmojo_lead_id) WHERE showmojo_lead_id IS NOT NULL;
CREATE INDEX ON leasing_pipeline (needs_review) WHERE needs_review = true;

-- ── Auto-update updated_at ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'leasing_pipeline_updated_at'
  ) THEN
    CREATE TRIGGER leasing_pipeline_updated_at
      BEFORE UPDATE ON leasing_pipeline
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;
