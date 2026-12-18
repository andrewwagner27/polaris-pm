alter table modus_alerts.config drop constraint config_mode_check,
 add constraint config_mode_check check(mode in ('off','pilot','owner','live')),
 add constraint owner_verified check(mode <> 'owner' or tested_at is not null);
create or replace function modus_alerts.enqueue(k text, event text, anchor uuid, shared uuid, expected_unit uuid)
returns void language plpgsql set search_path='' as $$
declare cfg modus_alerts.config; r record; unit uuid;
begin
  select * into cfg from modus_alerts.config where mode='live' or (mode='owner' and k in ('owner_message','owner_ticket','owner_comment'));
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
create or replace function modus_alerts.capture() returns trigger language plpgsql security definer set search_path='' as $$
declare oid uuid; anchor uuid; unit uuid; actor uuid; k text; event text; shared uuid;
begin
  select owner_id into oid from modus_alerts.config where mode in ('live','owner');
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
create or replace function public.modus_claim_alert(p_mode text,p_owner uuid,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg modus_alerts.config; j modus_alerts.jobs; dest text;
begin
  select * into cfg from modus_alerts.config where mode=p_mode and mode in ('pilot','live','owner')
    and owner_id=p_owner and phone=p_phone;
  if not found then return null; end if;
  for j in select * from modus_alerts.jobs where state='pending' and owner_id=cfg.owner_id
    and (kind='test')=(cfg.mode='pilot') and (p_mode <> 'owner' or (tenant_id is null and kind in ('owner_message','owner_ticket','owner_comment')))
    order by created_at limit 50 for update skip locked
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

