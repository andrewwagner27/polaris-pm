-- Tenant sign-up / claim rules for the throwaway e2e database (tests/db/cotenant-signup.e2e.mjs).
-- Applied AFTER the repo migrations, on a database whose `auth` schema is owned by a real
-- Supabase Auth (GoTrue) server. Not a production artifact.
--
-- Copied verbatim from repo migrations (production definitions):
--   protect_tenant_columns() + both email policies   20261108120000_wp1_tenant_isolation_tables.sql §2.8
--   wp1_is_staff_user(uuid)                           20261108120000_wp1_tenant_isolation_tables.sql
--   tenants_one_active_link_per_user, tenants_no_staff_link   20261114130000_security_hardening.sql §4
-- Reconstructed (defined in production before the repo existed; behaviour documented in
-- docs/launch/security-review.md and tests/tenant-claim.test.mjs):
--   tenant_claim_email_matches(email, invite_email): the signed-in user's VERIFIED email equals either
--   handle_new_user(): every new auth user gets a profiles row with role 'tenant'
--   landlord full access + a claimed tenant updating their own row (name/phone; column guard decides)

-- Columns the sign-up flow and portal read/write that the minimal base schema lacks.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS invite_email text, ADD COLUMN IF NOT EXISTS invite_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS lease_start date, ADD COLUMN IF NOT EXISTS lease_end date,
  ADD COLUMN IF NOT EXISTS emergency_contact_name text, ADD COLUMN IF NOT EXISTS emergency_contact_phone text,
  ADD COLUMN IF NOT EXISTS emergency_contact_relationship text, ADD COLUMN IF NOT EXISTS autopay_enabled boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS status text DEFAULT 'active', ADD COLUMN IF NOT EXISTS stripe_customer_id text,
  ADD COLUMN IF NOT EXISTS lease_document_url text, ADD COLUMN IF NOT EXISTS insurance_expires date,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE public.properties ADD COLUMN IF NOT EXISTS property_code text;
ALTER TABLE public.units ADD COLUMN IF NOT EXISTS payment_due_day int DEFAULT 1;
CREATE TABLE IF NOT EXISTS public.maintenance_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES public.tenants(id), unit_id uuid,
  category text, title text, description text, status text DEFAULT 'open', priority text, urgency text, photos text[],
  resolved_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), notes text,
  vendor_name text, vendor_phone text, vendor_email text, vendor_token text, vendor_pin text, vendor_token_expires_at timestamptz,
  scheduled_date date, scheduled_time text, cost numeric, property_name text, availability text, entry_instructions text,
  invoice_url text, invoice_notes text, nte_amount numeric, quote_amount numeric, quote_notes text, quote_submitted_at timestamptz,
  quote_approved_at timestamptz, quote_approved_by text, work_order_accepted_at timestamptz, work_order_accepted_by text,
  work_order_accepted_ip text, invoice_amount numeric, receipts jsonb, owner_approval_required boolean DEFAULT false,
  owner_approved_at timestamptz, billable_to_tenant boolean DEFAULT false, is_emergency boolean DEFAULT false,
  ai_generated boolean DEFAULT false, ai_intent_summary text);
CREATE TABLE IF NOT EXISTS public.maintenance_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid REFERENCES public.maintenance_requests(id),
  author_id uuid, author_name text, author_type text, body text, visible_to_tenant boolean DEFAULT true,
  created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES public.tenants(id),
  sender_id uuid, recipient_id uuid, body text, read boolean DEFAULT false, created_at timestamptz DEFAULT now());

-- ── reconstructed: verified-email rule ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tenant_claim_email_matches(p_email text, p_invite_email text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
     WHERE u.id = auth.uid() AND u.email_confirmed_at IS NOT NULL
       AND lower(u.email) IN (lower(coalesce(p_email, '')), lower(coalesce(p_invite_email, ''))));
$$;
GRANT EXECUTE ON FUNCTION public.tenant_claim_email_matches(text, text) TO authenticated;

-- ── reconstructed: profile on sign-up ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id, role, email) VALUES (NEW.id, 'tenant', NEW.email) ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ── verbatim: staff check (wp1) ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.wp1_is_staff_user(p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = p AND role = 'landlord');
$$;

-- ── verbatim: column guard (wp1 §2.8) ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.protect_tenant_columns() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  c_tenant_writable constant text[] := ARRAY[
    'name', 'phone', 'emergency_contact_name', 'emergency_contact_phone',
    'emergency_contact_relationship', 'user_id', 'updated_at'];
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR is_landlord() THEN
    RETURN NEW;
  END IF;

  IF OLD.user_id IS NULL THEN
    IF NEW.user_id IS DISTINCT FROM auth.uid()
       OR NOT tenant_claim_email_matches(OLD.email, OLD.invite_email) THEN
      RAISE EXCEPTION 'Tenant record can only be claimed by the invited tenant (verified email must match)'
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.user_id IS DISTINCT FROM auth.uid() OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Claimed tenant record cannot be reassigned, cleared, or modified by another user'
      USING ERRCODE = '42501';
  END IF;

  IF (to_jsonb(NEW) - c_tenant_writable) IS DISTINCT FROM (to_jsonb(OLD) - c_tenant_writable) THEN
    RAISE EXCEPTION 'Tenant sessions cannot modify protected tenant fields'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;
CREATE TRIGGER tenants_protect_columns BEFORE UPDATE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.protect_tenant_columns();

-- ── policies: two verbatim (wp1 §2.8), two reconstructed ───────────────────────────────────
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY landlord_full_tenants ON public.tenants TO authenticated
  USING (is_landlord()) WITH CHECK (is_landlord());                                   -- reconstructed
CREATE POLICY "Tenants can update their own record" ON public.tenants FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());                     -- reconstructed
CREATE POLICY "Tenants can select their own record by email" ON public.tenants FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR (user_id IS NULL AND tenant_claim_email_matches(email, invite_email)));
CREATE POLICY "Tenants can find their own record by email" ON public.tenants FOR UPDATE TO authenticated
  USING (user_id IS NULL AND tenant_claim_email_matches(email, invite_email))
  WITH CHECK (user_id = auth.uid() AND tenant_claim_email_matches(email, invite_email));

-- ── verbatim: security hardening §4 ────────────────────────────────────────────────────────
CREATE UNIQUE INDEX tenants_one_active_link_per_user ON public.tenants (user_id)
  WHERE user_id IS NOT NULL AND coalesce(archived, false) = false;
CREATE OR REPLACE FUNCTION public.tenants_no_staff_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id)
     AND public.wp1_is_staff_user(NEW.user_id) THEN
    RAISE EXCEPTION 'A tenant record cannot be linked to a management account'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tenants_no_staff_link
  BEFORE INSERT OR UPDATE OF user_id ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tenants_no_staff_link();

-- Tenants read their own unit/property (portal header); production scopes these with RLS too.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_self ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid() OR is_landlord());

-- ── maintenance: verbatim wp1 helpers (20261108120000 §2.1) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.wp1_my_tenant_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM tenants WHERE user_id = auth.uid();
$$;
CREATE OR REPLACE FUNCTION public.wp1_tenant_owns_request(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM maintenance_requests r JOIN tenants t ON t.id = r.tenant_id
                 WHERE r.id::text = p AND t.user_id = auth.uid());
$$;
REVOKE EXECUTE ON FUNCTION public.wp1_my_tenant_ids(), public.wp1_tenant_owns_request(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wp1_my_tenant_ids(), public.wp1_tenant_owns_request(text) TO authenticated;
-- reconstructed (production, pre-repo; "RLS lets a tenant read and insert their OWN tickets", 20261117 header)
ALTER TABLE public.maintenance_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY mr_landlord_all ON public.maintenance_requests TO authenticated USING (is_landlord()) WITH CHECK (is_landlord());
CREATE POLICY mr_tenant_read_own ON public.maintenance_requests FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_tenant_ids()));
CREATE POLICY mr_tenant_insert_own ON public.maintenance_requests FOR INSERT TO authenticated
  WITH CHECK (tenant_id IN (SELECT public.wp1_my_tenant_ids()));
CREATE POLICY mr_tenant_update_own ON public.maintenance_requests FOR UPDATE TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_tenant_ids())) WITH CHECK (tenant_id IN (SELECT public.wp1_my_tenant_ids()));
-- verbatim wp1 §2.6 comment policies (ALTERed there; created here)
ALTER TABLE public.maintenance_comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "landlord can read all comments" ON public.maintenance_comments FOR SELECT TO authenticated USING (is_landlord());
CREATE POLICY "tenant can read visible comments" ON public.maintenance_comments FOR SELECT TO authenticated
  USING (visible_to_tenant = true AND public.wp1_tenant_owns_request(request_id::text));
CREATE POLICY "authenticated can insert" ON public.maintenance_comments FOR INSERT TO authenticated
  WITH CHECK (is_landlord() OR (
    auth.uid() = author_id AND public.wp1_tenant_owns_request(request_id::text)
    AND visible_to_tenant = true AND coalesce(author_type, 'tenant') = 'tenant'));

-- ── saved bank accounts (production table, pre-repo; columns as the app reads/writes them) ─────────────────
CREATE TABLE IF NOT EXISTS public.tenant_payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES public.tenants(id),
  stripe_customer_id text, stripe_payment_method_id text UNIQUE, bank_name text, last4 text,
  status text DEFAULT 'active', created_at timestamptz DEFAULT now());
ALTER TABLE public.tenant_payment_methods ENABLE ROW LEVEL SECURITY;
-- reconstructed: a tenant manages only rows of their own tenant record (RentPaymentScreen.jsx filters the same way)
CREATE POLICY tpm_own ON public.tenant_payment_methods TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_tenant_ids())) WITH CHECK (tenant_id IN (SELECT public.wp1_my_tenant_ids()));
CREATE POLICY tpm_landlord ON public.tenant_payment_methods FOR SELECT TO authenticated USING (is_landlord());

-- ── messages: production columns used by the app + reconstructed per-tenant thread policies ─────────
-- INSERT is the verbatim WP1 policy (20261108120000 §2.9). The SELECT/UPDATE policies were created before the
-- repo; reconstructed as "own thread" (ROLLOUT_CHECKLIST §3 verifies the live ones).
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS agent_name text, ADD COLUMN IF NOT EXISTS agent_photo text;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.messages TO authenticated;
GRANT ALL ON public.messages TO service_role;
CREATE POLICY msg_landlord_all ON public.messages TO authenticated USING (is_landlord()) WITH CHECK (is_landlord());
CREATE POLICY msg_tenant_read_own ON public.messages FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.wp1_my_tenant_ids()));
CREATE POLICY msg_tenant_mark_read ON public.messages FOR UPDATE TO authenticated
  USING (recipient_id = auth.uid()) WITH CHECK (recipient_id = auth.uid());
CREATE POLICY "users can insert messages" ON public.messages FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = sender_id AND (is_landlord() OR (
    agent_name IS NULL AND agent_photo IS NULL
    AND tenant_id IN (SELECT tenants.id FROM tenants WHERE tenants.user_id = auth.uid())
    AND (recipient_id IS NULL OR public.wp1_is_staff_user(recipient_id)))));

-- verbatim wp1_my_property_ids (20261108120000 §2.1)
CREATE OR REPLACE FUNCTION public.wp1_my_property_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.property_id FROM tenants t JOIN units u ON u.id = t.unit_id
  WHERE t.user_id = auth.uid() AND u.property_id IS NOT NULL;
$$;
GRANT EXECUTE ON FUNCTION public.wp1_my_property_ids() TO authenticated;

-- ── storage.objects stand-in (policies only; files are not stored) with the WP1 landlord + own-folder rules ──
CREATE SCHEMA IF NOT EXISTS storage;
GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL,
  name text NOT NULL, owner uuid DEFAULT auth.uid(), created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON storage.objects TO authenticated;
GRANT ALL ON storage.objects TO service_role;
CREATE POLICY wp1_landlord_all_objects ON storage.objects TO authenticated
  USING (bucket_id IN ('maintenance-photos','inspection-photos','lease-documents','screening-reports','insurance-docs') AND public.is_landlord())
  WITH CHECK (bucket_id IN ('maintenance-photos','inspection-photos','lease-documents','screening-reports','insurance-docs') AND public.is_landlord());
CREATE OR REPLACE FUNCTION public.wp1_is_my_tenant_id(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM tenants WHERE id::text = p AND user_id = auth.uid());
$$;
GRANT EXECUTE ON FUNCTION public.wp1_is_my_tenant_id(text) TO authenticated;
CREATE POLICY wp1_tenant_read_lease_docs ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'lease-documents' AND public.wp1_is_my_tenant_id(split_part(name, '/', 1)));
