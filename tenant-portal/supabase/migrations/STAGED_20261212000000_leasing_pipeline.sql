-- Leasing pipeline: tracks prospects from vacancy through move-in.
-- Integrates with ShowMojo via the showmojo-webhook Edge Function.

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
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_name    text        NOT NULL,
  email            text,
  phone            text,
  unit_id          uuid        REFERENCES units(id) ON DELETE SET NULL,
  stage            leasing_stage NOT NULL DEFAULT 'inquiry',
  showing_at       timestamptz,
  applied_at       timestamptz,
  approved_at      timestamptz,
  notes            text,
  showmojo_lead_id text        UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Landlord RLS: owners see all prospects for their properties.
ALTER TABLE leasing_pipeline ENABLE ROW LEVEL SECURITY;

CREATE POLICY "landlord_all" ON leasing_pipeline
  USING (
    EXISTS (
      SELECT 1 FROM units u
      JOIN properties p ON p.id = u.property_id
      WHERE u.id = leasing_pipeline.unit_id
        AND p.owner_id = auth.uid()
    )
    OR leasing_pipeline.unit_id IS NULL
  );

-- Allow the service role (Edge Function) to upsert without RLS.
-- The Edge Function runs with SUPABASE_SERVICE_ROLE_KEY.

CREATE INDEX ON leasing_pipeline (stage);
CREATE INDEX ON leasing_pipeline (unit_id);
CREATE INDEX ON leasing_pipeline (showmojo_lead_id) WHERE showmojo_lead_id IS NOT NULL;

-- Auto-update updated_at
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
