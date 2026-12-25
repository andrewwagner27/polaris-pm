-- Undo STAGED_20261225000000_management_only_data. Put the previous website back FIRST: the new one reads the private tables.
-- WARNING: this makes private notes readable by the tenant they are about again. Notes are copied back; the private
-- tables are kept, so nothing is lost whichever way this goes.
-- NOT PART OF ANY NORMAL ROLLBACK. The previous website works with STAGED_20261225000000 still in place, so go back to it
-- and leave this protection on. The file refuses to run unless the owner has decided to expose the notes, by first running
--   set modus.expose_private_notes = 'yes';
begin;
set local lock_timeout = '5s';
do $$ begin if coalesce(current_setting('modus.expose_private_notes', true), '') <> 'yes' then
  raise exception 'Stopped: this would let tenants read private notes again, with repair costs and the owner''s e-mail. Roll back the website and leave this in place.'; end if; end $$;
drop trigger if exists zz_tenants_keep_private on public.tenants;
drop trigger if exists zz_units_keep_private on public.units;
update tenants t set notes = p.notes, eviction_watch = p.eviction_watch, eviction_flagged_at = p.eviction_flagged_at from tenant_private p where p.tenant_id = t.id;
update units u set entry_instructions = p.entry_instructions from unit_private p where p.unit_id = u.id;
do $$ declare d text := pg_get_functiondef('public.a3_collections(date,text,uuid)'::regprocedure); begin
  execute replace(d, 'EXISTS (SELECT 1 FROM tenant_private tp WHERE tp.tenant_id = tn.id AND tp.eviction_watch)', 'coalesce(tn.eviction_watch, false)'); end $$;
drop trigger if exists zz_maintenance_keep_private on public.maintenance_requests;
update maintenance_requests m set cost = p.cost, nte_amount = p.nte_amount, quote_amount = p.quote_amount, quote_notes = p.quote_notes,
  invoice_url = p.invoice_url, invoice_notes = p.invoice_notes, invoice_amount = p.invoice_amount, receipts = p.receipts from maintenance_private p where p.request_id = m.id;
alter policy wp1_tenant_read_maintenance_photos on storage.objects using (bucket_id = 'maintenance-photos' and wp1_tenant_owns_request((storage.foldername(name))[1]));
drop function if exists public.maintenance_keep_private(), public.my_building();
drop function if exists public.tenants_keep_private(), public.units_keep_private();
alter policy tenant_select_own_unit on public.units using (exists (select 1 from tenants t where t.user_id = auth.uid() and t.unit_id = units.id));
drop policy if exists tenant_select_own_property on public.properties;
create policy tenant_select_own_property on public.properties for select to authenticated using (exists (select 1 from units u join tenants t on t.unit_id = u.id where u.property_id = properties.id and t.user_id = auth.uid()));
create or replace function public.wp1_my_property_ids() returns setof uuid language sql stable security definer set search_path to 'public' as $function$
  SELECT u.property_id FROM tenants t JOIN units u ON u.id = t.unit_id
  WHERE t.user_id = auth.uid() AND u.property_id IS NOT NULL;
$function$;
alter policy "Tenants can insert own maintenance" on public.maintenance_requests with check (tenant_id in (select tenants.id from tenants where tenants.user_id = auth.uid()));
drop trigger if exists aa_stamp_tenant_write on public.messages;
drop trigger if exists aa_stamp_tenant_write on public.maintenance_comments;
drop function if exists public.stamp_tenant_write();
alter policy "manager can insert approval requests" on public.manager_approval_requests with check (is_manager_for(property_id) and submitted_by = auth.uid());
-- resolve_owner_id_by_email stays server-only: no page or function calls it.
notify pgrst, 'reload schema';
commit;
