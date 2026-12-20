-- STAGED (NOT APPLIED until the owner approves).
-- The owner manages the building themself (decision 2026-12-19), so they are texted about every new maintenance
-- ticket, tenant message and tenant reply on a ticket, as well as emergencies and unpaid rent.
-- - Messages: at most one text per unit every 5 minutes. Replies: at most one per ticket every 5 minutes.
--   New tickets and emergencies are never held back.
-- - An emergency always gets the URGENT text: it replaces the ordinary text about the same ticket or message when
--   that has not gone out yet, and is sent as well when it has.
-- Tenant texts are unchanged.
-- Functions are edited in place and refuse to run if they differ from the reviewed version.
begin;
do $$
declare d text; n text; f text;
begin
  d := replace(pg_get_functiondef('modus_alerts.enqueue(text,text,uuid,uuid,uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$mode='owner' and k in ('owner_emergency','owner_unpaid')$x$, $x$mode='owner' and k like 'owner\_%'$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version'; end if;
  d := n;
  n := replace(d, $x$declare cfg modus_alerts.config; r record; unit uuid;$x$, $x$declare cfg modus_alerts.config; r record; unit uuid; base text; ticket uuid;$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version (variables)'; end if;
  d := n;
  n := replace(d, $x$  if k in ('owner_message','owner_ticket','owner_comment') then return; end if;$x$, $x$  if k='owner_ticket' and auth.uid()=cfg.owner_id then return; end if;
  if k='owner_emergency' then
    base:=replace(event,'emergency:message:','messages:');
    if exists(select 1 from modus_alerts.jobs j where j.owner_id=cfg.owner_id and j.event_key=base and j.kind=k) then return; end if;
    update modus_alerts.jobs j set kind=k where j.owner_id=cfg.owner_id and j.event_key=base
      and j.kind in ('owner_ticket','owner_message') and j.state='pending';
    if found then return; end if;
    if base=event and exists(select 1 from modus_alerts.jobs j where j.owner_id=cfg.owner_id and j.event_key=event) then event:=event||':urgent'; end if;
  elsif k='owner_message' then
    perform pg_advisory_xact_lock(hashtextextended(unit::text,88));
    if exists(select 1 from modus_alerts.jobs j where j.owner_id=cfg.owner_id and j.kind=k and j.unit_id=unit
      and j.created_at>now()-interval '5 minutes' and j.state not in ('failed','skipped','undelivered')) then return; end if;
  elsif k='owner_comment' then
    select c.request_id into ticket from public.maintenance_comments c where 'maintenance_comments:'||c.id=event;
    perform pg_advisory_xact_lock(hashtextextended(ticket::text,89));
    if exists(select 1 from modus_alerts.jobs j join public.maintenance_comments c on j.event_key='maintenance_comments:'||c.id
      where c.request_id=ticket and j.owner_id=cfg.owner_id and j.kind=k
      and j.created_at>now()-interval '5 minutes' and j.state not in ('failed','skipped','undelivered')) then return; end if;
  end if;$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version (owner kinds)'; end if;
  execute n;

  foreach f in array array['public.modus_claim_alert(text,uuid,text)', 'modus_alerts.wake_owner()'] loop
    d := replace(pg_get_functiondef(f::regprocedure), E'\r', '');
    n := replace(d, $x$kind in ('owner_emergency','owner_unpaid')$x$, $x$kind like 'owner\_%'$x$);
    if n = d then raise exception '% differs from the reviewed version', f; end if;
    execute n;
  end loop;
end $$;
commit;
