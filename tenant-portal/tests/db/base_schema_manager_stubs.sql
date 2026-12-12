-- Stub tables needed for 20261210000000_manager_workspace.sql to run on the
-- minimal test database. These replicate only the columns the migration
-- references in FK constraints, RLS policies, and function bodies.
-- They are NOT full copies of the production tables.

-- is_staff() helper used in messages/maintenance_comments policies.
CREATE FUNCTION public.is_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role IN ('landlord','manager')
  ) $$;

-- leases (also created by 20261201000000_lease_financial_boundary — stub if not already present)
CREATE TABLE IF NOT EXISTS public.leases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id     uuid REFERENCES public.units(id),
  start_date  date
);
ALTER TABLE public.leases ENABLE ROW LEVEL SECURITY;

-- maintenance_requests
CREATE TABLE IF NOT EXISTS public.maintenance_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id     uuid REFERENCES public.units(id),
  title       text,
  status      text DEFAULT 'open'
);
ALTER TABLE public.maintenance_requests ENABLE ROW LEVEL SECURITY;

-- messages
CREATE TABLE IF NOT EXISTS public.messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES public.tenants(id),
  body        text
);
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

-- vendors
CREATE TABLE IF NOT EXISTS public.vendors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid REFERENCES public.properties(id),
  name        text
);
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;

-- inspections
CREATE TABLE IF NOT EXISTS public.inspections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES public.tenants(id),
  status      text
);
ALTER TABLE public.inspections ENABLE ROW LEVEL SECURITY;

-- maintenance_comments
CREATE TABLE IF NOT EXISTS public.maintenance_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid REFERENCES public.maintenance_requests(id),
  author_id   uuid REFERENCES auth.users(id),
  body        text
);
ALTER TABLE public.maintenance_comments ENABLE ROW LEVEL SECURITY;

-- bulletins
CREATE TABLE IF NOT EXISTS public.bulletins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid REFERENCES public.properties(id),
  title       text
);
ALTER TABLE public.bulletins ENABLE ROW LEVEL SECURITY;
