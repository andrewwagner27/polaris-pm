-- Synthetic Unit 12 shared-lease fixture (no production data).
-- Landlord, one property, Unit 12 shared by two tenants on one $1,500 lease,
-- plus Unit 3 with a solo tenant who has no lease record (legacy tenant path).
BEGIN;
UPDATE a2_settings SET cutover_date = '2026-11-01', cutover_set_at = now();
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'alisia@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a2', 'jaida@test.invalid'),
  ('00000000-0000-0000-0000-0000000000a3', 'solo@test.invalid');
INSERT INTO landlords (id, user_id, email, stripe_account_id, stripe_onboarded) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000aa01', 'landlord@test.invalid', 'acct_test_fixture', true);
INSERT INTO properties (id, name, owner_email, accounting_entity_id) VALUES
  ('00000000-0000-0000-0000-0000000000d1', 'Test Manor', 'landlord@test.invalid', '00000000-0000-0000-0000-0000000000e2');
INSERT INTO units (id, property_id, unit_number, rent_amount) VALUES
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000d1', '12', 1500),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d1', '3', 900);
INSERT INTO tenants (id, user_id, unit_id, name, email) VALUES
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000012', 'Alisia Test', 'alisia@test.invalid'),
  ('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-000000000012', 'Jaida Test', 'jaida@test.invalid'),
  ('00000000-0000-0000-0000-0000000001a3', '00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-000000000003', 'Solo Test', 'solo@test.invalid');
INSERT INTO leases (id, unit_id, start_date) VALUES
  ('00000000-0000-0000-0000-0000000002a0', '00000000-0000-0000-0000-000000000012', '2026-11-01');
INSERT INTO lease_tenants (lease_id, tenant_id) VALUES
  ('00000000-0000-0000-0000-0000000002a0', '00000000-0000-0000-0000-0000000001a1'),
  ('00000000-0000-0000-0000-0000000002a0', '00000000-0000-0000-0000-0000000001a2');
INSERT INTO recurring_charges (id, tenant_id, lease_id, category, amount, start_date) VALUES
  ('00000000-0000-0000-0000-0000000003a0', '00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000002a0', 'Rent', 1500, '2026-12-01'),
  ('00000000-0000-0000-0000-0000000003a3', '00000000-0000-0000-0000-0000000001a3', NULL, 'Rent', 900, '2026-12-01');
COMMIT;
-- Generate the December charges as the scheduler would (service role).
BEGIN;
SET LOCAL role service_role;
SELECT count(*) FROM a2_generate_charges('2026-12-01');
COMMIT;
