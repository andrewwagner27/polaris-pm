BEGIN;

CREATE TABLE public.renters_insurance_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  answer text NOT NULL CHECK (answer IN ('yes', 'no', 'unsure')),
  prior_provider text CHECK (prior_provider IN ('hemlane', 'other')),
  proof_path text,
  verified_expires_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (prior_provider IS NULL OR answer = 'unsure'),
  CHECK (proof_path IS NULL OR (
    answer = 'yes' AND proof_path = tenant_id::text || '/' || id::text
  )),
  CHECK (verified_expires_on IS NULL OR proof_path IS NOT NULL)
);

CREATE INDEX renters_insurance_reports_tenant_latest
  ON public.renters_insurance_reports (tenant_id, created_at DESC, id DESC);

CREATE FUNCTION public.renters_insurance_access(p_tenant text, p_staff boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenants t
    JOIN public.units u ON u.id = t.unit_id
    JOIN public.properties p ON p.id = u.property_id
    WHERE t.id::text = p_tenant AND NOT coalesce(t.archived, false)
      AND CASE WHEN p_staff THEN
        public.is_manager_for(p.id) OR (
          public.is_landlord() AND lower(p.owner_email) = lower(auth.jwt()->>'email')
        )
      ELSE t.user_id = auth.uid() END
  );
$$;

REVOKE ALL ON FUNCTION public.renters_insurance_access(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.renters_insurance_access(text, boolean) TO authenticated;

ALTER TABLE public.renters_insurance_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.renters_insurance_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.renters_insurance_reports TO authenticated;
GRANT INSERT (id, tenant_id, answer, prior_provider, proof_path) ON public.renters_insurance_reports TO authenticated;
GRANT UPDATE (verified_expires_on) ON public.renters_insurance_reports TO authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('renters-insurance', 'renters-insurance', false, 10485760,
  ARRAY['application/pdf', 'image/jpeg', 'image/png']);

CREATE POLICY insurance_report_read ON public.renters_insurance_reports
  FOR SELECT TO authenticated USING (
    public.renters_insurance_access(tenant_id::text, false) OR public.renters_insurance_access(tenant_id::text, true)
  );
CREATE POLICY insurance_report_submit ON public.renters_insurance_reports
  FOR INSERT TO authenticated WITH CHECK (
    public.renters_insurance_access(tenant_id::text, false) AND (
      proof_path IS NULL OR EXISTS (
        SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'renters-insurance' AND o.name = proof_path
      )
    )
  );
CREATE POLICY insurance_report_verify ON public.renters_insurance_reports
  FOR UPDATE TO authenticated
  USING (public.renters_insurance_access(tenant_id::text, true) AND proof_path IS NOT NULL)
  WITH CHECK (public.renters_insurance_access(tenant_id::text, true));

CREATE POLICY insurance_proof_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'renters-insurance' AND cardinality(storage.foldername(name)) = 1
    AND public.renters_insurance_access((storage.foldername(name))[1], false));
CREATE POLICY insurance_proof_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'renters-insurance' AND (
    public.renters_insurance_access((storage.foldername(name))[1], false)
    OR public.renters_insurance_access((storage.foldername(name))[1], true)
  ));
CREATE POLICY insurance_proof_cleanup ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'renters-insurance'
    AND public.renters_insurance_access((storage.foldername(name))[1], false)
    AND NOT EXISTS (SELECT 1 FROM public.renters_insurance_reports r WHERE r.proof_path = name));

CREATE VIEW public.latest_renters_insurance_reports WITH (security_invoker = true) AS
  SELECT DISTINCT ON (tenant_id) id, tenant_id, answer, prior_provider, proof_path, verified_expires_on
  FROM public.renters_insurance_reports
  ORDER BY tenant_id, created_at DESC, id DESC;
REVOKE ALL ON public.latest_renters_insurance_reports FROM PUBLIC, anon;
GRANT SELECT ON public.latest_renters_insurance_reports TO authenticated;

COMMIT;
