-- STAGED (NOT APPLIED until the owner approves).
-- New-ticket texts to the owner: at most 3 per unit per hour.
-- Before this, every new ticket texted the owner with no limit, so a tenant account (or a script using one) could send
-- the owner hundreds of texts, each one billed by Twilio. Tickets past the limit are still saved and still show in
-- Maintenance; only the extra text is skipped. Emergencies are not limited: an URGENT text always goes out.
-- The function is edited in place and refuses to run if it differs from the reviewed version.
begin;
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('modus_alerts.enqueue(text,text,uuid,uuid,uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$  if k='owner_ticket' and auth.uid()=cfg.owner_id then return; end if;
$x$, $x$  if k='owner_ticket' and auth.uid()=cfg.owner_id then return; end if;
  if k='owner_ticket' then
    perform pg_advisory_xact_lock(hashtextextended(unit::text,90));
    if (select count(*) from modus_alerts.jobs j where j.owner_id=cfg.owner_id and j.kind=k and j.unit_id=unit
      and j.created_at>now()-interval '1 hour' and j.state not in ('failed','skipped','undelivered'))>=3 then return; end if;
  end if;
$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version'; end if;
  execute n;
end $$;
commit;
