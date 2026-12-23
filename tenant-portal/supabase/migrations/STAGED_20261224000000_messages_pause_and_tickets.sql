-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261224000000_messages_pause_and_tickets.sql
-- Two additions for the landlord's Messages page:
--   1. ai_pauses: "Pause AI". One row per tenant whose conversation management has taken over. The assistant
--      (api/_lib/aiPause.js) writes nothing there while the row exists. Landlord only; tenants and managers can't see it.
--   2. An insert policy so the landlord can create a maintenance ticket for a tenant (until now only tenants could).
-- No existing row, column or policy is changed.
begin;

do $$ begin
  if to_regclass('public.ai_pauses') is not null then raise exception 'ai_pauses already exists'; end if;
  if to_regprocedure('public.is_landlord()') is null then raise exception 'is_landlord() is required'; end if;
end $$;

create table public.ai_pauses (
  tenant_id  uuid primary key references public.tenants(id) on delete cascade,
  paused_at  timestamptz not null default now(),
  paused_by  uuid default auth.uid()
);
alter table public.ai_pauses enable row level security;
revoke all on public.ai_pauses from public, anon, authenticated;
grant select, insert, delete on public.ai_pauses to authenticated;
grant all on public.ai_pauses to service_role;
create policy ai_pauses_landlord on public.ai_pauses for all to authenticated
  using (public.is_landlord()) with check (public.is_landlord());

create policy "Landlord can create maintenance" on public.maintenance_requests for insert to authenticated
  with check (public.is_landlord() and tenant_id is not null
    and exists (select 1 from public.tenants t where t.id = maintenance_requests.tenant_id and t.unit_id is not distinct from maintenance_requests.unit_id));

commit;
