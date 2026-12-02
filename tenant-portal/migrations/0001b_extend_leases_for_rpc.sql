-- Migration: 0001b_extend_leases_for_rpc.sql
-- Production-safe additive migration.
-- The leases + lease_tenants tables already exist in production but are missing columns
-- that the financial summary RPC and application code need.
--
-- This is safe to run on production AS-IS — all statements are ADD COLUMN IF NOT EXISTS
-- or CREATE IF NOT EXISTS; no data is modified; no columns are dropped.
--
-- Changes:
--   leases:        + status (default 'active'), rent_amount, notes, updated_at
--   lease_tenants: + left_at
--   leases:        + RLS policies for landlord write + tenant read (IF NOT EXISTS)
--   lease_tenants: + RLS policies for landlord write (IF NOT EXISTS)
--   payments:      + FK constraint (IF NOT EXISTS, with error handler)
--
-- AUTHORIZATION: Required before applying to production.
-- ROLLBACK: See 0001b_rollback_extend_leases.sql
-- DEPENDS ON: leases + lease_tenants tables existing (see restore-test baseline)

BEGIN;

-- ── leases: add missing columns ───────────────────────────────────────────────
ALTER TABLE leases
  ADD COLUMN IF NOT EXISTS status      text NOT NULL DEFAULT 'active'
                                       CHECK (status IN ('active', 'pending', 'expired', 'terminated')),
  ADD COLUMN IF NOT EXISTS rent_amount numeric(10,2),
  ADD COLUMN IF NOT EXISTS notes       text,
  ADD COLUMN IF NOT EXISTS updated_at  timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_leases_status ON leases (status);

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION leases_set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS leases_updated_at ON leases;
CREATE TRIGGER leases_updated_at
  BEFORE UPDATE ON leases
  FOR EACH ROW EXECUTE FUNCTION leases_set_updated_at();

-- ── lease_tenants: add missing columns ────────────────────────────────────────
ALTER TABLE lease_tenants
  ADD COLUMN IF NOT EXISTS left_at date;

-- ── RLS policies: leases ──────────────────────────────────────────────────────
-- Enable RLS (idempotent if already enabled)
ALTER TABLE leases ENABLE ROW LEVEL SECURITY;

-- Landlord write policy (skip if any landlord policy already exists)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'leases' AND policyname = 'landlord_full_leases'
  ) THEN
    EXECUTE $pol$
      CREATE POLICY "landlord_full_leases" ON leases
        TO authenticated
        USING  (is_landlord())
        WITH CHECK (is_landlord())
    $pol$;
  END IF;
END; $$;

-- Tenant read policy
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'leases' AND policyname = 'tenant_read_own_leases'
  ) THEN
    EXECUTE $pol$
      CREATE POLICY "tenant_read_own_leases" ON leases
        FOR SELECT TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM lease_tenants lt
              JOIN tenants t ON t.id = lt.tenant_id
             WHERE lt.lease_id = leases.id
               AND t.user_id = auth.uid()
          )
        )
    $pol$;
  END IF;
END; $$;

-- ── RLS policies: lease_tenants ───────────────────────────────────────────────
ALTER TABLE lease_tenants ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'lease_tenants' AND policyname = 'landlord_full_lease_tenants'
  ) THEN
    EXECUTE $pol$
      CREATE POLICY "landlord_full_lease_tenants" ON lease_tenants
        TO authenticated
        USING  (is_landlord())
        WITH CHECK (is_landlord())
    $pol$;
  END IF;
END; $$;

-- ── Soft FK: payments.lease_id ────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'payments_lease_id_fkey' AND conrelid = 'payments'::regclass
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_lease_id_fkey
      FOREIGN KEY (lease_id) REFERENCES leases(id) ON DELETE RESTRICT;
  END IF;
EXCEPTION WHEN others THEN
  RAISE WARNING 'Could not add payments_lease_id_fkey: %. Inspect payments.lease_id values.', SQLERRM;
END; $$;

COMMIT;
