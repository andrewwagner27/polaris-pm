-- Only an operator can nominate a delivered owner test for binding.
create table modus_alerts.owner_dispatch (
 singleton boolean primary key default true check(singleton), test_sid text,
 nonce uuid, issued timestamptz, checked timestamptz, request_id bigint
);
create function modus_alerts.wake_owner() returns void language plpgsql security definer set search_path='' as $$
declare token uuid:=gen_random_uuid();
begin
 if not exists(select from modus_alerts.owner_dispatch where test_sid is not null) and
 not exists(select from modus_alerts.config c join modus_alerts.jobs j using(owner_id)
 where c.mode='owner' and j.kind in ('owner_message','owner_ticket','owner_comment')
 and j.tenant_id is null and j.state='pending') then return; end if;
 update modus_alerts.owner_dispatch set nonce=token,issued=now(),request_id=net.http_post(
 url:='https://www.getmodusam.com/api/cron?job=owner-alerts',
 headers:=jsonb_build_object('Authorization','Bearer '||token),body:='{}'::jsonb,timeout_milliseconds:=45000);
end $$;
create function public.owner_dispatch_start(token uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare s text; oid uuid;
begin
 update modus_alerts.owner_dispatch set nonce=null,checked=now() where nonce=token and issued>now()-interval '55 seconds' returning test_sid into s;
 if not found then return null; end if;
 if s is not null then
 select owner_id into oid from modus_alerts.jobs where sid=s and kind='test' and tenant_id is null;
 else select owner_id into oid from modus_alerts.config where mode='owner'; end if;
 if exists(select from public.landlords where is_active and auth_user_id=oid) then
 return jsonb_build_object('owner',oid,'test',s); end if;
 return null;
end $$;
create function public.bind_owner_alerts(s text, mobile text) returns void language plpgsql security definer set search_path='' as $$
declare oid uuid;
begin
 update modus_alerts.owner_dispatch set test_sid=null where test_sid=s;
 if not found then raise exception 'No binding request'; end if;
 select owner_id into strict oid from modus_alerts.jobs where sid=s and kind='test' and tenant_id is null;
 if public.sms_is_opted_out(mobile) is not false or exists(select from public.tenants where public.sms_us_phone(phone)=mobile or phone_e164=mobile)
 then raise exception 'Invalid owner phone'; end if;
 update modus_alerts.jobs set state='delivered' where sid=s;
 insert into modus_alerts.config(owner_id,phone,tested_at) values(oid,mobile,now());
end $$;
revoke all on function modus_alerts.wake_owner(),public.owner_dispatch_start(uuid),public.bind_owner_alerts(text,text) from public,anon,authenticated;
grant execute on function public.owner_dispatch_start(uuid),public.bind_owner_alerts(text,text) to service_role;
