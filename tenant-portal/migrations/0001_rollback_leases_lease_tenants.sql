-- Rollback: 0001_rollback_leases_lease_tenants.sql
-- Removes the leases/lease_tenants tables and associated FK.
-- Only safe if no application code has written to these tables in production.
-- Review lease_tenants and leases rows before running in production.

BEGIN;

-- Remove soft FK on payments first
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_lease_id_fkey;

-- Remove junction table (references leases)
DROP TABLE IF EXISTS lease_tenants;

-- Remove trigger and function
DROP TRIGGER IF EXISTS leases_updated_at ON leases;
DROP FUNCTION IF EXISTS leases_set_updated_at();

-- Remove primary table
DROP TABLE IF EXISTS leases;

COMMIT;
