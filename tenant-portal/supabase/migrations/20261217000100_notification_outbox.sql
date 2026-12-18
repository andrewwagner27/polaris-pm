-- No schedule or recipients installed by this migration. Only administration can
-- bind an owner to a verified phone. A separate signed-in opt-in is required.
create schema if not exists modus_alerts;
alter table public.sms_consent_events alter column terms_version set default 'resident-sms-v2';
revoke all on schema modus_alerts from public, anon, authenticated;
create table modus_alerts.config (
  singleton boolean primary key default true check(singleton),
  owner_id uuid not null, phone text not null check(phone ~ '^[+]1[2-9][0-9]{9}$'),
  mode text not null default 'off' check(mode in ('off','pilot','live')),
  consent_at timestamptz, tested_at timestamptz,
  check(mode <> 'live' or tested_at is not null)
);
create table modus_alerts.owner_events (
  owner_id uuid not null, phone text not null, enabled boolean not null,
  method text not null, recorded_at timestamptz default now(), terms_version text default 'owner-v1'
);
create table modus_alerts.jobs (
  id uuid primary key default gen_random_uuid(), owner_id uuid not null,
  event_key text not null, kind text not null check(kind in
    ('test','message','maintenance','rent','owner_message','owner_ticket','owner_comment')),
  anchor_id uuid, tenant_id uuid, lease_id uuid, unit_id uuid,
  consent_at timestamptz not null, created_at timestamptz default now() not null,
  state text not null default 'pending', sid text unique,
  unique(event_key,owner_id)
);
create index alerts_pending on modus_alerts.jobs(created_at) where state='pending';
create index alerts_recent on modus_alerts.jobs(tenant_id,kind,created_at);
revoke all on all tables in schema modus_alerts from public,anon,authenticated;

create function modus_alerts.reset_config() returns trigger language plpgsql set search_path='' as $$
begin
  if (new.phone,new.owner_id) is distinct from (old.phone,old.owner_id) then
    new.consent_at=null; new.tested_at=null; new.mode='off';
  end if;
  if new.mode<>old.mode or new.owner_id<>old.owner_id or new.phone<>old.phone then
    update modus_alerts.jobs set state='skipped' where state='pending';
  end if;
  return new;
end $$;
create trigger reset_config before update on modus_alerts.config for each row execute function modus_alerts.reset_config();

-- STOP applies to the owner's enrollment as well as resident consent. START
-- removes a carrier block only and never reinstates consent.
create function modus_alerts.owner_stop() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.opted_in_at is null then
    with revoked as (
      update modus_alerts.config set consent_at=null where phone=new.phone_e164 and consent_at is not null returning *
    ) insert into modus_alerts.owner_events(owner_id,phone,enabled,method)
      select owner_id,phone,false,'stop' from revoked;
  end if;
  return new;
end $$;
create trigger owner_stop after insert or update on public.sms_opt_outs for each row execute function modus_alerts.owner_stop();

create function public.modus_alert_preferences(action text default 'read') returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg modus_alerts.config;
begin
  select * into cfg from modus_alerts.config where owner_id=auth.uid() for update;
  if not found then return jsonb_build_object('mode','off'); end if;
  if action in ('enable','disable') then
    if action='enable' and public.sms_is_opted_out(cfg.phone) is not false then raise exception 'blocked'; end if;
    update modus_alerts.config set consent_at=case when action='enable' then clock_timestamp() end returning * into cfg;
    insert into modus_alerts.owner_events(owner_id,phone,enabled,method) values(cfg.owner_id,cfg.phone,action='enable','settings');
  elsif action='test' then
    if cfg.mode<>'pilot' or cfg.consent_at is null then raise exception 'not in pilot'; end if;
    insert into modus_alerts.jobs(owner_id,event_key,kind,consent_at)
    values(cfg.owner_id,'test:'||date_trunc('hour',now() at time zone 'UTC'),'test',cfg.consent_at);
  end if;
  return jsonb_build_object('mode',cfg.mode,'last4',right(cfg.phone,4),'enabled',cfg.consent_at is not null,
    'tested',cfg.tested_at is not null,'counts',(select jsonb_build_array(
      count(*) filter(where state='delivered'),
      count(*) filter(where state in ('pending','claimed','queued','sending','sent','unknown')),
      count(*) filter(where state in ('failed','undelivered'))) from modus_alerts.jobs
      where owner_id=cfg.owner_id and created_at>=now()-interval '30 days'));
end $$;
revoke all on function public.modus_alert_preferences(text) from public,anon;
grant execute on function public.modus_alert_preferences(text) to authenticated;

create function modus_alerts.scope_for(tid uuid, oid uuid) returns uuid
language sql stable set search_path='' as $$
  select t.unit_id from public.tenants t join public.units u on u.id=t.unit_id
  join public.properties p on p.id=u.property_id
  where t.id=tid and t.status='active' and not coalesce(t.archived,false)
    and public.resolve_owner_id_by_email(p.owner_email)=oid
$$;
create function modus_alerts.current_lease(tid uuid) returns uuid language sql stable set search_path='' as $$
  select l.id from public.leases l join public.tenants t on t.unit_id=l.unit_id
  where t.id=tid and l.id=public.lease_current_for_tenant(tid)
    and l.start_date<=public.a2_today() and (l.end_date is null or l.end_date>=public.a2_today())
$$;

create function modus_alerts.enqueue(k text, event text, anchor uuid, shared uuid, expected_unit uuid)
returns void language plpgsql set search_path='' as $$
declare cfg modus_alerts.config; r record; unit uuid;
begin
  select * into cfg from modus_alerts.config where mode='live';
  if not found then return; end if;
  unit=modus_alerts.scope_for(anchor,cfg.owner_id);
  if unit is null or unit is distinct from expected_unit then return; end if;
  if shared is not null and shared is distinct from modus_alerts.current_lease(anchor) then return; end if;
  if k like 'owner_%' then
    if cfg.consent_at is not null then
      insert into modus_alerts.jobs(owner_id,event_key,kind,anchor_id,unit_id,consent_at)
      values(cfg.owner_id,event,k,anchor,unit,cfg.consent_at) on conflict do nothing;
    end if;
    return;
  end if;
  for r in select t.id,t.sms_consent_at from public.tenants t
    where t.unit_id=unit and (t.id=anchor or (shared is not null and modus_alerts.current_lease(t.id)=shared))
      and public.sms_destination(t.id) is not null order by t.id
  loop
    if k='message' then
      perform pg_advisory_xact_lock(hashtextextended(r.id::text,87));
      if exists(select 1 from modus_alerts.jobs where tenant_id=r.id and kind=k
        and created_at>now()-interval '5 minutes' and state not in ('failed','skipped','undelivered')) then continue; end if;
    end if;
    insert into modus_alerts.jobs(owner_id,event_key,kind,anchor_id,tenant_id,lease_id,unit_id,consent_at)
    values(cfg.owner_id,event||':'||r.id,k,anchor,r.id,shared,unit,r.sms_consent_at) on conflict do nothing;
  end loop;
end $$;

create function modus_alerts.capture() returns trigger language plpgsql security definer set search_path='' as $$
declare oid uuid; anchor uuid; unit uuid; actor uuid; k text; event text; shared uuid;
begin
  select owner_id into oid from modus_alerts.config where mode='live';
  if not found then return new; end if;
  event=tg_table_name||':'||new.id;
  if tg_table_name='messages' then
    if new.agent_name is not null or new.sender_id is null or new.source is distinct from 'in_app'
       or new.sms_request_key is not null then return new; end if;
    anchor=new.tenant_id; shared=new.lease_id;
    select unit_id,user_id into unit,actor from public.tenants where id=anchor;
    if new.sender_id=actor then
      -- The private assistant tab is not a message to the household.
      if shared is null and modus_alerts.current_lease(anchor) is not null and
         exists(select 1 from public.lease_tenants lt where lt.lease_id=modus_alerts.current_lease(anchor)
         and lt.tenant_id<>anchor and modus_alerts.current_lease(lt.tenant_id)=lt.lease_id) then return new; end if;
      k='owner_message';
    elsif new.sender_id=oid or public.is_manager_for_tenant(new.sender_id,anchor) then k='message';
    else return new; end if;
  elsif tg_table_name='maintenance_requests' then
    anchor=new.tenant_id; unit=new.unit_id;
    if tg_op='INSERT' then k='owner_ticket';
    else
      if (new.status,new.scheduled_date,new.scheduled_time) is not distinct from
         (old.status,old.scheduled_date,old.scheduled_time) then return new; end if;
      k='maintenance'; event=event||':'||txid_current();
    end if;
    shared=modus_alerts.current_lease(anchor);
  else
    if new.visible_to_tenant is not true or new.author_id is null or
       coalesce(new.author_type,'') in ('system','vendor','pm_to_vendor') then return new; end if;
    select tenant_id,unit_id into anchor,unit from public.maintenance_requests where id=new.request_id;
    shared=modus_alerts.current_lease(anchor);
    if new.author_id=oid or public.is_manager_for_tenant(new.author_id,anchor) then k='maintenance';
    elsif exists(select 1 from public.tenants t where t.user_id=new.author_id and t.unit_id=unit
      and (t.id=anchor or modus_alerts.current_lease(t.id)=shared)) then k='owner_comment';
    else return new; end if;
  end if;
  perform modus_alerts.enqueue(k,event,anchor,shared,unit);
  return new;
exception when others then
  -- A notification outage must never prevent a repair request or message.
  raise warning 'Modus alert capture failed for % (%)',tg_table_name,sqlstate;
  return new;
end $$;
create trigger alert_message after insert on public.messages for each row execute function modus_alerts.capture();
create trigger alert_ticket after insert or update of status,scheduled_date,scheduled_time on public.maintenance_requests for each row execute function modus_alerts.capture();
create trigger alert_comment after insert on public.maintenance_comments for each row execute function modus_alerts.capture();

-- Only consider today's posted rent, never an inferred monthly amount.
create function modus_alerts.rent_due(tid uuid) returns boolean language plpgsql set search_path='' as $$
declare d jsonb;
begin
  if (select count(*) from public.lease_tenants where tenant_id=tid)>1 then return false; end if;
  d=public.a2_pay_rent_internal(tid);
  return (d->>'ledger_active')::boolean and (d->>'payable_cents')::bigint>0
    and (d->>'pending_cents')::bigint=0 and (d->>'stale_pending_cents')::bigint=0
    and exists(select from jsonb_array_elements(d->'rent_lines') line
      where (line->>'due_date')::date=public.a2_today() and (line->>'open_cents')::bigint>0);
end $$;
create function modus_alerts.queue_rent_at(local_hour int) returns void language plpgsql set search_path='' as $$
declare r record; oid uuid;
begin
  select owner_id into oid from modus_alerts.config where mode='live';
  if not found or local_hour<>10 then return; end if;
  for r in select t.id,t.unit_id from public.tenants t
    where modus_alerts.scope_for(t.id,oid) is not null and public.sms_destination(t.id) is not null
      and not exists(select from modus_alerts.jobs where kind='rent' and tenant_id=t.id
        and event_key='rent:'||public.a2_today()||':'||t.id)
  loop
    begin
      if modus_alerts.rent_due(r.id) then
        perform modus_alerts.enqueue('rent','rent:'||public.a2_today(),r.id,null,r.unit_id);
      end if;
    exception when others then raise warning 'Rent alert skipped (%)',sqlstate;
    end;
  end loop;
end $$;

create function public.modus_queue_rent() returns void language sql security definer set search_path='' as $$
  select modus_alerts.queue_rent_at(extract(hour from now() at time zone 'America/New_York')::int)
$$;

-- Claim once before contacting Twilio. An uncertain result must never be replayed.
create function public.modus_claim_alert(p_mode text,p_owner uuid,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg modus_alerts.config; j modus_alerts.jobs; dest text;
begin
  select * into cfg from modus_alerts.config where mode=p_mode and mode in ('pilot','live')
    and owner_id=p_owner and phone=p_phone;
  if not found then return null; end if;
  for j in select * from modus_alerts.jobs where state='pending' and owner_id=cfg.owner_id
    and (kind='test')=(cfg.mode='pilot') order by created_at limit 50 for update skip locked
  loop
    dest=null;
    if j.created_at>now()-interval '15 minutes' and (j.kind='test' or
       modus_alerts.scope_for(j.anchor_id,cfg.owner_id)=j.unit_id) then
      if j.tenant_id is null and cfg.consent_at=j.consent_at and public.sms_is_opted_out(cfg.phone) is false then
        dest=cfg.phone;
      elsif cfg.mode='live' and j.tenant_id is not null and
        modus_alerts.scope_for(j.tenant_id,cfg.owner_id)=j.unit_id and
        (j.lease_id is null or (modus_alerts.current_lease(j.tenant_id)=j.lease_id and
          modus_alerts.current_lease(j.anchor_id)=j.lease_id)) and
        (j.kind<>'rent' or modus_alerts.rent_due(j.tenant_id)) then
        select public.sms_destination(id) into dest from public.tenants
          where id=j.tenant_id and sms_consent_at=j.consent_at;
        if dest=cfg.phone then dest=null; end if;
      end if;
    end if;
    if dest is null then
      update modus_alerts.jobs set state='skipped' where id=j.id;
    else
      update modus_alerts.jobs set state='claimed' where id=j.id;
      return jsonb_build_object('id',j.id,'kind',j.kind,'phone',dest);
    end if;
  end loop;
  return null;
end $$;

create function modus_alerts.receipt(message_id text, outcome text) returns void language plpgsql set search_path='' as $$
declare j modus_alerts.jobs;
begin
  if outcome not in ('queued','sending','sent','delivered','failed','undelivered') then return; end if;
  update modus_alerts.jobs set state=outcome where sid=message_id and
    array_position(array['queued','sending','sent'],state) <
    array_position(array['queued','sending','sent','delivered','failed','undelivered'],outcome)
    returning * into j;
  if j.kind='test' and outcome='delivered' then
    update modus_alerts.config set tested_at=now() where mode='pilot' and owner_id=j.owner_id and consent_at=j.consent_at;
  end if;
end $$;
create function modus_alerts.receive_status() returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.message_sid,69));
  perform modus_alerts.receipt(new.message_sid,new.status);
  return new;
end $$;
create trigger alert_receipt after insert on public.sms_delivery_log for each row execute function modus_alerts.receive_status();

create function public.modus_finish_alert(p_id uuid,p_sid text,p_state text) returns void
language plpgsql security definer set search_path='' as $$
declare outcome text;
begin
  if p_state not in ('queued','failed','unknown') or (p_state='queued')<>(p_sid is not null)
    then raise exception 'Invalid delivery state'; end if;
  if p_sid is not null then perform pg_advisory_xact_lock(hashtextextended(p_sid,69)); end if;
  update modus_alerts.jobs set sid=p_sid,state=p_state where id=p_id and state='claimed';
  if not found then return; end if;
  for outcome in select status from public.sms_delivery_log where message_sid=p_sid loop
    perform modus_alerts.receipt(p_sid,outcome);
  end loop;
end $$;
revoke all on all functions in schema modus_alerts from public,anon,authenticated;
revoke all on function public.modus_queue_rent(),public.modus_claim_alert(text,uuid,text),
  public.modus_finish_alert(uuid,text,text) from public,anon,authenticated;
grant execute on function public.modus_queue_rent(),public.modus_claim_alert(text,uuid,text),
  public.modus_finish_alert(uuid,text,text) to service_role;
