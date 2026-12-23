-- Release 2: management-only information leaves the tables a tenant can read (F-05, F-18, F-19).
-- STAGED: apply by hand after STAGED_20261224000000. Safe to run twice.
--
-- Row rules can't hide one column of a tenant's own row, so the private values move to tables only the owner can read:
--   tenant_private: the landlord's private notes and the eviction flag
--   unit_private:   entry instructions (for example a lockbox code)
-- Nothing is lost: every value is copied and checked before the readable copy is cleared, in one transaction.
-- The old columns stay (empty). If an older page still writes to one, a trigger moves the text to the private table,
-- so a note can never become readable again.
begin;
set local lock_timeout = '5s';

create table if not exists public.tenant_private (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  notes text, eviction_watch boolean not null default false, eviction_flagged_at timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists public.unit_private (
  unit_id uuid primary key references public.units(id) on delete cascade,
  entry_instructions text, updated_at timestamptz not null default now()
);
alter table public.tenant_private enable row level security;
alter table public.unit_private enable row level security;
revoke all on public.tenant_private, public.unit_private from public, anon, authenticated;
grant select, insert, update on public.tenant_private, public.unit_private to authenticated;
grant all on public.tenant_private, public.unit_private to service_role;

drop policy if exists tenant_private_owner on public.tenant_private;
create policy tenant_private_owner on public.tenant_private for all to authenticated using (is_landlord()) with check (is_landlord());
drop policy if exists unit_private_owner on public.unit_private;
create policy unit_private_owner on public.unit_private for all to authenticated using (is_landlord()) with check (is_landlord());
-- A manager of the property needs to know how to get in; they can read it, not change it.
drop policy if exists unit_private_manager on public.unit_private;
create policy unit_private_manager on public.unit_private for select to authenticated
  using (unit_id in (select u.id from units u where u.property_id in (select my_manager_property_ids())));

-- Joins older text with newer text without losing either.
create or replace function public.keep_private_text(p_old text, p_new text) returns text language sql immutable set search_path to 'public' as $$
  select case when coalesce(btrim(p_new), '') = '' then p_old
              when coalesce(btrim(p_old), '') = '' or position(p_old in p_new) > 0 then p_new
              when position(p_new in p_old) > 0 then p_old
              else p_old || E'\n\n' || p_new end;
$$;
revoke all on function public.keep_private_text(text, text) from public, anon, authenticated;

create or replace function public.tenants_keep_private() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  insert into tenant_private as p (tenant_id, notes, eviction_watch, eviction_flagged_at)
  values (new.id, nullif(btrim(new.notes), ''), coalesce(new.eviction_watch, false), new.eviction_flagged_at)
  on conflict (tenant_id) do update set
    notes = keep_private_text(p.notes, new.notes), eviction_watch = p.eviction_watch or coalesce(new.eviction_watch, false),
    eviction_flagged_at = coalesce(new.eviction_flagged_at, p.eviction_flagged_at), updated_at = now();
  update tenants set notes = null, eviction_watch = false, eviction_flagged_at = null where id = new.id;
  return null;
end $$;
create or replace function public.units_keep_private() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  insert into unit_private as p (unit_id, entry_instructions) values (new.id, nullif(btrim(new.entry_instructions), ''))
  on conflict (unit_id) do update set entry_instructions = keep_private_text(p.entry_instructions, new.entry_instructions), updated_at = now();
  update units set entry_instructions = null where id = new.id;
  return null;
end $$;
revoke all on function public.tenants_keep_private(), public.units_keep_private() from public, anon, authenticated;

-- Move what is there today, then prove every value arrived before clearing the readable copy.
insert into tenant_private as p (tenant_id, notes, eviction_watch, eviction_flagged_at)
  select id, notes, coalesce(eviction_watch, false), eviction_flagged_at from tenants
  where notes is not null or eviction_watch or eviction_flagged_at is not null
  on conflict (tenant_id) do update set notes = keep_private_text(p.notes, excluded.notes),
    eviction_watch = p.eviction_watch or excluded.eviction_watch, eviction_flagged_at = coalesce(excluded.eviction_flagged_at, p.eviction_flagged_at);
insert into unit_private as p (unit_id, entry_instructions) select id, entry_instructions from units where entry_instructions is not null
  on conflict (unit_id) do update set entry_instructions = keep_private_text(p.entry_instructions, excluded.entry_instructions);
do $$ begin
  if exists (select 1 from tenants t left join tenant_private p on p.tenant_id = t.id
             where (coalesce(btrim(t.notes), '') <> '' and position(t.notes in coalesce(p.notes, '')) = 0)
                or (t.eviction_watch and not coalesce(p.eviction_watch, false))
                or (t.eviction_flagged_at is not null and p.eviction_flagged_at is distinct from t.eviction_flagged_at))
     or exists (select 1 from units u left join unit_private p on p.unit_id = u.id
                where coalesce(btrim(u.entry_instructions), '') <> '' and position(u.entry_instructions in coalesce(p.entry_instructions, '')) = 0)
  then raise exception 'A private value did not copy. Nothing was changed.'; end if;
end $$;
update tenants set notes = null, eviction_watch = false, eviction_flagged_at = null where notes is not null or eviction_watch or eviction_flagged_at is not null;
update units set entry_instructions = null where entry_instructions is not null;

drop trigger if exists zz_tenants_keep_private on public.tenants;
create trigger zz_tenants_keep_private after insert or update on public.tenants for each row
  when (new.notes is not null or new.eviction_watch or new.eviction_flagged_at is not null) execute function public.tenants_keep_private();
drop trigger if exists zz_units_keep_private on public.units;
create trigger zz_units_keep_private after insert or update on public.units for each row
  when (new.entry_instructions is not null) execute function public.units_keep_private();

-- The collections report shows the eviction flag to the owner: read it from its new place. Nothing else in it changes.
do $$ declare d text := pg_get_functiondef('public.a3_collections(date,text,uuid)'::regprocedure);
  a constant text := 'coalesce(tn.eviction_watch, false)'; b constant text := 'EXISTS (SELECT 1 FROM tenant_private tp WHERE tp.tenant_id = tn.id AND tp.eviction_watch)';
begin
  if position(b in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then raise exception 'a3_collections is not the version this migration was written for'; end if;
  execute replace(d, a, b);
end $$;

-- F-18: after move-out (archived) a former tenant keeps their own payments, messages and documents, but no longer
-- sees the unit's current rent or the building board, and can't open or edit repair tickets there.
alter policy tenant_select_own_unit on public.units using (exists (select 1 from tenants t
  where t.user_id = auth.uid() and t.unit_id = units.id and coalesce(t.archived, false) = false));
alter policy tenant_select_own_property on public.properties using (exists (select 1 from units u join tenants t on t.unit_id = u.id
  where u.property_id = properties.id and t.user_id = auth.uid() and coalesce(t.archived, false) = false));
create or replace function public.wp1_my_property_ids() returns setof uuid language sql stable security definer set search_path to 'public' as $function$
  SELECT u.property_id FROM tenants t JOIN units u ON u.id = t.unit_id
  WHERE t.user_id = auth.uid() AND u.property_id IS NOT NULL AND coalesce(t.archived, false) = false;
$function$;
alter policy "Tenants can insert own maintenance" on public.maintenance_requests with check (exists (select 1 from tenants t
  where t.id = maintenance_requests.tenant_id and t.user_id = auth.uid() and coalesce(t.archived, false) = false
    and (maintenance_requests.unit_id is null or maintenance_requests.unit_id = t.unit_id)));   -- and only for their own unit

-- What a tenant writes carries their own name and the real time: no comment signed "Property Manager", no backdated message.
create or replace function public.stamp_tenant_write() returns trigger language plpgsql set search_path to 'public' as $$
declare v_name text;
begin
  if current_user not in ('authenticated', 'anon') or is_staff() or is_landlord() then return new; end if;
  new.created_at := now();
  if tg_table_name = 'maintenance_comments' then
    select t.name into v_name from tenants t where t.user_id = auth.uid() order by coalesce(t.archived, false) limit 1;
    new.author_name := coalesce(v_name, 'Tenant');
  end if;
  return new;
end $$;
revoke all on function public.stamp_tenant_write() from public, anon, authenticated;
drop trigger if exists aa_stamp_tenant_write on public.messages;
create trigger aa_stamp_tenant_write before insert on public.messages for each row execute function public.stamp_tenant_write();
drop trigger if exists aa_stamp_tenant_write on public.maintenance_comments;
create trigger aa_stamp_tenant_write before insert on public.maintenance_comments for each row execute function public.stamp_tenant_write();

-- A manager's request to the owner starts undecided. Nobody but the server can turn an e-mail address into a login id.
alter policy "manager can insert approval requests" on public.manager_approval_requests
  with check (is_manager_for(property_id) and submitted_by = auth.uid() and status = 'pending' and resolved_by is null and resolved_at is null);
revoke all on function public.resolve_owner_id_by_email(text) from public, anon, authenticated;
grant execute on function public.resolve_owner_id_by_email(text) to service_role;

notify pgrst, 'reload schema';
commit;
