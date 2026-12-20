-- STAGED (NOT APPLIED until the owner approves).
-- The owner is texted about every new maintenance ticket (owner decision 2026-12-19), as well as emergencies and
-- unpaid rent. Ordinary messages and ticket replies still do not text the owner. Tenant texts are unchanged.
-- An emergency found in a ticket's words always gets the URGENT text: it replaces the ticket text when that has not
-- gone out yet, and is sent as well when it has.
-- Functions are edited in place and refuse to run if they differ from the reviewed version.
begin;
do $$
declare d text; n text; f text;
begin
  d := replace(pg_get_functiondef('modus_alerts.enqueue(text,text,uuid,uuid,uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$mode='owner' and k in ('owner_emergency','owner_unpaid')$x$, $x$mode='owner' and k in ('owner_emergency','owner_unpaid','owner_ticket')$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version'; end if;
  d := n;
  n := replace(d, $x$  if k in ('owner_message','owner_ticket','owner_comment') then return; end if;$x$, $x$  if k in ('owner_message','owner_comment') or (k='owner_ticket' and auth.uid()=cfg.owner_id) then return; end if;
  if k='owner_emergency' then
    update modus_alerts.jobs j set kind=k where j.owner_id=cfg.owner_id and j.event_key=event and j.kind='owner_ticket' and j.state='pending';
    if found then return; end if;
    if exists(select 1 from modus_alerts.jobs j where j.owner_id=cfg.owner_id and j.event_key=event and j.kind='owner_ticket') then event:=event||':urgent'; end if;
  end if;$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version (owner kinds)'; end if;
  execute n;

  foreach f in array array['public.modus_claim_alert(text,uuid,text)', 'modus_alerts.wake_owner()'] loop
    d := replace(pg_get_functiondef(f::regprocedure), E'\r', '');
    n := replace(d, $x$kind in ('owner_emergency','owner_unpaid')$x$, $x$kind in ('owner_emergency','owner_unpaid','owner_ticket')$x$);
    if n = d then raise exception '% differs from the reviewed version', f; end if;
    execute n;
  end loop;
end $$;
commit;
