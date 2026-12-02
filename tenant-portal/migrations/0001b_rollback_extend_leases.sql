-- Rollback: 0001b_rollback_extend_leases.sql
-- Removes the columns and objects added by 0001b.
-- Only safe if no application code has written to these new columns in production.
-- Review data before running in production.

BEGIN;

-- Remove trigger + function
DROP TRIGGER IF EXISTS leases_updated_at ON leases;
DROP FUNCTION IF EXISTS leases_set_updated_at();

-- Remove policies added by 0001b
DROP POLICY IF EXISTS "landlord_full_leases"       ON leases;
DROP POLICY IF EXISTS "tenant_read_own_leases"      ON leases;
DROP POLICY IF EXISTS "landlord_full_lease_tenants" ON lease_tenants;

-- Remove FK
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_lease_id_fkey;

-- Remove added columns
ALTER TABLE lease_tenants DROP COLUMN IF EXISTS left_at;
ALTER TABLE leases
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS notes,
  DROP COLUMN IF EXISTS rent_amount,
  DROP COLUMN IF EXISTS status;

COMMIT;
