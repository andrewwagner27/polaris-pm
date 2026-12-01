-- supabase/seed/qa/qa_seed.sql
-- QA test accounts for local Supabase only.
-- Apply to LOCAL Supabase: psql postgresql://postgres:postgres@localhost:54321/postgres -f supabase/seed/qa/qa_seed.sql
-- NEVER apply to production Supabase.
--
-- After applying, run the app against local Supabase and confirm:
--   1. QA landlord can log in and see QA units/tenants (not production data)
--   2. QA solo tenant can see balance and payment screens
--   3. QA co-tenants share Unit B2 and each has an independent saved payment method
--   4. The dashboard shows ONE finance alert for Unit B2 (not two)

BEGIN;

-- ── QA Auth Users (local Supabase auth.users) ─────────────────────────────
-- Passwords are set via supabase CLI after seeding:
--   npx supabase auth create-user --email qa-landlord@modus.test --password <password>
-- These UUIDs are stable for QA references; replace if your local stack uses different values.

INSERT INTO auth.users (id, email, email_confirmed_at, created_at, updated_at, role)
VALUES
  ('qa000001-0000-4000-8000-000000000001', 'qa-landlord@modus.test',         now(), now(), now(), 'authenticated'),
  ('qa000002-0000-4000-8000-000000000002', 'qa-tenant-solo@modus.test',       now(), now(), now(), 'authenticated'),
  ('qa000003-0000-4000-8000-000000000003', 'qa-cotenant-primary@modus.test',  now(), now(), now(), 'authenticated'),
  ('qa000004-0000-4000-8000-000000000004', 'qa-cotenant-secondary@modus.test',now(), now(), now(), 'authenticated')
ON CONFLICT (id) DO NOTHING;

-- ── QA Properties ────────────────────────────────────────────────────────
INSERT INTO properties (id, name, address, city, state)
VALUES
  ('qa000010-0000-4000-8000-000000000010', 'QA Test Building', '1 Test Street', 'Testville', 'CA')
ON CONFLICT (id) DO NOTHING;

-- ── QA Units ────────────────────────────────────────────────────────────
INSERT INTO units (id, property_id, unit_number, rent_amount)
VALUES
  ('qa000020-0000-4000-8000-000000000020', 'qa000010-0000-4000-8000-000000000010', 'A1', 1200),  -- solo tenant
  ('qa000021-0000-4000-8000-000000000021', 'qa000010-0000-4000-8000-000000000010', 'B2', 1500)   -- co-tenant pair
ON CONFLICT (id) DO NOTHING;

-- ── QA Tenants ──────────────────────────────────────────────────────────
INSERT INTO tenants (id, user_id, name, email, unit_id, lease_start, lease_end)
VALUES
  -- Solo tenant scenario
  ('qa000030-0000-4000-8000-000000000030', 'qa000002-0000-4000-8000-000000000002', 'QA Solo Tenant',          'qa-tenant-solo@modus.test',       'qa000020-0000-4000-8000-000000000020', '2026-01-01', '2027-01-01'),
  -- Co-tenant scenario (Unit B2)
  ('qa000031-0000-4000-8000-000000000031', 'qa000003-0000-4000-8000-000000000003', 'QA Co-Tenant Primary',    'qa-cotenant-primary@modus.test',  'qa000021-0000-4000-8000-000000000021', '2026-01-01', '2027-01-01'),
  ('qa000032-0000-4000-8000-000000000032', 'qa000004-0000-4000-8000-000000000004', 'QA Co-Tenant Secondary',  'qa-cotenant-secondary@modus.test','qa000021-0000-4000-8000-000000000021', '2026-01-01', '2027-01-01')
ON CONFLICT (id) DO NOTHING;

-- ── QA Lease (co-tenant pair) ────────────────────────────────────────────
INSERT INTO leases (id, unit_id, start_date, end_date, rent_cents)
VALUES
  ('qa000040-0000-4000-8000-000000000040', 'qa000021-0000-4000-8000-000000000021', '2026-01-01', '2027-01-01', 150000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO lease_tenants (lease_id, tenant_id)
VALUES
  ('qa000040-0000-4000-8000-000000000040', 'qa000031-0000-4000-8000-000000000031'),
  ('qa000040-0000-4000-8000-000000000040', 'qa000032-0000-4000-8000-000000000032')
ON CONFLICT DO NOTHING;

COMMIT;
