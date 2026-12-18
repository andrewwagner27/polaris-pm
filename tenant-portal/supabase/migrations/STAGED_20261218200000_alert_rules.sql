-- STAGED (NOT APPLIED until the owner approves).
-- 1. Owner texts: only emergencies and unpaid rent (owner decision 2026-12-14 and 2026-12-18). Ordinary messages,
--    tickets and replies no longer text the owner; management still gets them by e-mail.
-- 2. Tenant texts: the owner can switch them on and off in Settings. This migration leaves them OFF.
-- 3. Rent reminder texts go out 3 days before rent is due and on the due date (was: the due date only).
-- 4. a2_pay_rent_internal uses the tenant's current lease again (lost since STAGED_20261208000000), so a renewal
--    never mixes the old lease with the new one.
-- Functions are edited in place and refuse to run if they differ from the reviewed version.
begin;

alter table modus_alerts.jobs drop constraint jobs_kind_check, add constraint jobs_kind_check check (kind in
  ('test','message','maintenance','rent','owner_message','owner_ticket','owner_comment','owner_emergency','owner_unpaid'));

do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('modus_alerts.enqueue(text,text,uuid,uuid,uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$mode='owner' and k in ('owner_message','owner_ticket','owner_comment')$x$, $x$mode='owner' and k in ('owner_emergency','owner_unpaid')$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version'; end if;
  d := n;
  n := replace(d, $x$  if k like 'owner_%' then$x$, $x$  if k in ('owner_message','owner_ticket','owner_comment') then return; end if;
  if k like 'owner_%' then$x$);
  if n = d then raise exception 'enqueue differs from the reviewed version (owner kinds)'; end if;
  execute n;

  -- A ticket the tenant marks urgent texts the owner even if the browser never reaches the notification endpoint.
  d := replace(pg_get_functiondef('modus_alerts.capture()'::regprocedure), E'\r', '');
  n := replace(d, $x$if tg_op='INSERT' then k='owner_ticket';$x$, $x$if tg_op='INSERT' then k=case when new.priority='urgent' then 'owner_emergency' else 'owner_ticket' end;$x$);
  if n = d then raise exception 'capture differs from the reviewed version'; end if;
  execute n;

  d := replace(pg_get_functiondef('public.modus_claim_alert(text,uuid,text)'::regprocedure), E'\r', '');
  n := replace(d, $x$kind in ('owner_message','owner_ticket','owner_comment')$x$, $x$kind in ('owner_emergency','owner_unpaid')$x$);
  if n = d then raise exception 'modus_claim_alert differs from the reviewed version'; end if;
  execute n;

  d := replace(pg_get_functiondef('modus_alerts.rent_due(uuid)'::regprocedure), E'\r', '');
  n := replace(d, $x$(line->>'due_date')::date=public.a2_today()$x$, $x$(line->>'due_date')::date in (public.a2_today(), public.a2_today()+3)$x$);
  if n = d then raise exception 'rent_due differs from the reviewed version'; end if;
  d := n;
  n := regexp_replace(d, 'if \(select count\(\*\) from public\.lease_tenants where tenant_id=tid\)>1 then return false; end if;', '');
  if n = d then raise exception 'rent_due differs from the reviewed version (lease count)'; end if;
  execute n;

  if to_regprocedure('public.a2_pay_rent_internal(uuid)') is not null and to_regprocedure('public.lease_current_for_tenant(uuid)') is not null then
    d := replace(pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure), E'\r', '');
    n := regexp_replace(d, 'SELECT lt\.lease_id INTO v_lease_id\s+FROM lease_tenants lt WHERE lt\.tenant_id = p_tenant LIMIT 1;', 'v_lease_id := lease_current_for_tenant(p_tenant);');
    if n <> d then execute n; end if;
  end if;
end $$;

-- Called by the server when it recognises an emergency or finds unpaid rent. Same event twice = one text.
create function public.modus_owner_alert(p_kind text, p_event text, p_tenant uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_kind not in ('owner_emergency','owner_unpaid') or coalesce(p_event,'')='' then raise exception 'Invalid alert'; end if;
  perform modus_alerts.enqueue(p_kind, p_event, p_tenant, null, (select unit_id from public.tenants where id=p_tenant));
end $$;
revoke all on function public.modus_owner_alert(text,text,uuid) from public,anon,authenticated;
grant execute on function public.modus_owner_alert(text,text,uuid) to service_role;

-- The owner's own switch for tenant texts. Needs a delivered test. Only tenants who agreed to texts ever get one.
create function public.modus_tenant_texts(p_on boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if p_on is null then raise exception 'Invalid choice'; end if;
  update modus_alerts.config set mode=case when p_on then 'live' else 'owner' end
    where owner_id=auth.uid() and mode in ('owner','live') and tested_at is not null;
  if not found then raise exception 'Not available'; end if;
  return public.modus_alert_preferences('read');
end $$;
revoke all on function public.modus_tenant_texts(boolean) from public,anon;
grant execute on function public.modus_tenant_texts(boolean) to authenticated;

-- The minute job: also wakes the sender for tenant texts, and at 10 a.m. Eastern for rent reminders.
create or replace function modus_alerts.wake_owner() returns void language plpgsql security definer set search_path='' as $$
declare token uuid:=gen_random_uuid(); ny timestamp:=now() at time zone 'America/New_York';
begin
 if not exists(select from modus_alerts.owner_dispatch where test_sid is not null) and
 not exists(select from modus_alerts.config c join modus_alerts.jobs j using(owner_id)
 where j.state='pending' and (c.mode='live' or (c.mode='owner' and j.kind in ('owner_emergency','owner_unpaid') and j.tenant_id is null))) and
 not exists(select from modus_alerts.config where mode='live' and extract(hour from ny)=10 and extract(minute from ny)::int%5=0) then return; end if;
 update modus_alerts.owner_dispatch set nonce=token,issued=now(),request_id=net.http_post(
 url:='https://www.getmodusam.com/api/cron?job=owner-alerts',
 headers:=jsonb_build_object('Authorization','Bearer '||token),body:='{}'::jsonb,timeout_milliseconds:=45000);
end $$;
create or replace function public.owner_dispatch_start(token uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare s text; oid uuid; m text:='owner';
begin
 update modus_alerts.owner_dispatch set nonce=null,checked=now() where nonce=token and issued>now()-interval '55 seconds' returning test_sid into s;
 if not found then return null; end if;
 if s is not null then
 select owner_id into oid from modus_alerts.jobs where sid=s and kind='test' and tenant_id is null;
 else select owner_id,mode into oid,m from modus_alerts.config where mode in ('owner','live'); end if;
 if exists(select from public.landlords where is_active and auth_user_id=oid) then
 return jsonb_build_object('owner',oid,'test',s,'mode',m); end if;
 return null;
end $$;
revoke all on function modus_alerts.wake_owner(),public.owner_dispatch_start(uuid) from public,anon,authenticated;
grant execute on function public.owner_dispatch_start(uuid) to service_role;
commit;
