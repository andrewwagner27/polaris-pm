-- Migration: 0001_create_leases_lease_tenants.sql
-- Creates contractual lease records (leases) and lease membership junction (lease_tenants).
-- These tables are the authoritative source for who is on a lease, independent of financial activity.
-- A2 accounting functions continue to be the authoritative source of financial balances.
--
-- AUTHORIZATION: Required before applying to production.
-- ROLLBACK: See 0001_rollback_leases_lease_tenants.sql
-- SAFE TO RE-RUN: Yes (IF NOT EXISTS guards)

BEGIN;

-- ── leases ────────────────────────────────────────────────────────────────────
-- One row per contractual lease period on a unit.
-- A unit may have multiple sequential (or overlapping) leases over time.

CREATE TABLE IF NOT EXISTS leases (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id     uuid        NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  start_date  date        NOT NULL,
  end_date    date,
  status      text        NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'pending', 'expired', 'terminated')),
  rent_amount numeric(10,2),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_leases_unit_id ON leases (unit_id);
CREATE INDEX IF NOT EXISTS idx_leases_status  ON leases (status);

-- Auto-update updated_at on change
CREATE OR REPLACE FUNCTION leases_set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS leases_updated_at ON leases;
CREATE TRIGGER leases_updated_at
  BEFORE UPDATE ON leases
  FOR EACH ROW EXECUTE FUNCTION leases_set_updated_at();

-- ── lease_tenants ─────────────────────────────────────────────────────────────
-- Junction: which tenants are on which lease.
-- A tenant may be on multiple leases over time (sequential; overlapping is unusual).
-- A lease may have multiple tenants (co-tenants / roommates).

CREATE TABLE IF NOT EXISTS lease_tenants (
  lease_id   uuid  NOT NULL REFERENCES leases(id)  ON DELETE RESTRICT,
  tenant_id  uuid  NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  joined_at  date,
  left_at    date,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lease_id, tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_lease_tenants_tenant_id ON lease_tenants (tenant_id);

-- ── RLS: leases ───────────────────────────────────────────────────────────────
ALTER TABLE leases ENABLE ROW LEVEL SECURITY;

-- Landlords: full access
CREATE POLICY "landlord_full_leases" ON leases
  TO authenticated
  USING  (is_landlord())
  WITH CHECK (is_landlord());

-- Tenants: read-only for leases they are party to
CREATE POLICY "tenant_read_own_leases" ON leases
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM lease_tenants lt
        JOIN tenants t ON t.id = lt.tenant_id
       WHERE lt.lease_id = leases.id
         AND t.user_id = auth.uid()
    )
  );

-- ── RLS: lease_tenants ────────────────────────────────────────────────────────
ALTER TABLE lease_tenants ENABLE ROW LEVEL SECURITY;

-- Landlords: full access
CREATE POLICY "landlord_full_lease_tenants" ON lease_tenants
  TO authenticated
  USING  (is_landlord())
  WITH CHECK (is_landlord());

-- Tenants: read-only for their own lease_tenants rows (and co-tenants on the same lease)
CREATE POLICY "tenant_read_own_lease_tenants" ON lease_tenants
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM tenants t WHERE t.id = tenant_id AND t.user_id = auth.uid()
    )
    OR
    EXISTS (
      SELECT 1 FROM lease_tenants self
        JOIN tenants t ON t.id = self.tenant_id
       WHERE self.lease_id = lease_tenants.lease_id
         AND t.user_id = auth.uid()
    )
  );

-- ── Soft FK: payments.lease_id ────────────────────────────────────────────────
-- payments already has a lease_id uuid column; add a FK constraint now that leases exists.
-- This validates future inserts; existing NULL rows are unaffected.
-- If existing rows have invalid lease_id values, run the cleanup script first.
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
