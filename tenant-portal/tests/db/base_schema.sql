-- Minimal reconstruction of the production base schema (tables that pre-date
-- the repo migrations), used ONLY to apply the real repo migrations to a
-- throwaway local Postgres for database-backed tests. Not a production artifact.
-- Columns are limited to those the migrations and functions under test use.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);   -- a real Auth server may already own it
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE public.ownership_entities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, type text);
CREATE TABLE public.accounting_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_entity_id uuid REFERENCES public.ownership_entities(id), name text NOT NULL);
CREATE TABLE public.landlords (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, email text UNIQUE,
  stripe_account_id text, stripe_onboarded boolean DEFAULT false);
CREATE TABLE public.properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, owner_email text,
  address text, city text, state text, zip text,
  accounting_entity_id uuid REFERENCES public.accounting_entities(id));
CREATE TABLE public.units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid REFERENCES public.properties(id),
  unit_number text, rent_amount numeric);
CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, unit_id uuid REFERENCES public.units(id),
  name text, email text, phone text, archived boolean DEFAULT false,
  eviction_watch boolean DEFAULT false, eviction_flagged_at timestamptz,
  created_at timestamptz DEFAULT now());
CREATE TABLE public.recurring_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES public.tenants(id),
  category text, amount numeric, start_date date, end_date date, frequency text DEFAULT 'monthly',
  status text DEFAULT 'active');
CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES public.tenants(id),
  unit_id uuid REFERENCES public.units(id), lease_id uuid,
  amount numeric, amount_cents bigint, status text, paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), category text, balance_due numeric, due_date date,
  stripe_payment_intent_id text UNIQUE, platform_fee_cents bigint, owner_stripe_account text,
  source text, failure_reason text);
CREATE TABLE public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, unit_id uuid, category text,
  description text, amount numeric, vendor_name text, date date);

CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, full_name text, email text);
-- Landlord = signed-in user whose profile role is landlord (same shape the migrations' self-tests rely on).
CREATE FUNCTION public.is_landlord() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'landlord') $$;
INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-00000000aa01', 'landlord@test.invalid') ON CONFLICT DO NOTHING;
INSERT INTO public.profiles (id, role, email) VALUES ('00000000-0000-0000-0000-00000000aa01', 'landlord', 'landlord@test.invalid');

INSERT INTO public.ownership_entities (id, name) VALUES ('00000000-0000-0000-0000-0000000000e1', 'Test Owner LLC');
INSERT INTO public.accounting_entities (id, owner_entity_id, name)
VALUES ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e1', 'Test Books');
