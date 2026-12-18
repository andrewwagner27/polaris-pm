-- Authenticated owner request only, called from the production service role.
-- No changes to configuration, pilot gate or recurring consent.
create function public.owner_sms_check(p_owner uuid,p_phone text,p_send boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job modus_alerts.jobs;
begin
  if not exists(select from public.landlords l join public.profiles p on p.id=l.auth_user_id
    where l.is_active and p.role='landlord' and p.id=p_owner and exists
    (select from public.properties where public.resolve_owner_id_by_email(owner_email)=p_owner))
    or (select count(*) from public.landlords where is_active)<>1
    or exists(select from modus_alerts.config) then return null; end if;
  if public.sms_us_phone(p_phone) is distinct from p_phone or p_phone is null
    or public.sms_is_opted_out(p_phone) is not false or exists(select from public.tenants
    where public.sms_us_phone(phone)=p_phone or phone_e164=p_phone) then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('owner-test:'||p_owner,23));
  select * into job from modus_alerts.jobs where owner_id=p_owner and kind='test'
    and created_at>now()-interval '1 hour' order by created_at desc limit 1;
  if p_send then
    if found then return null; end if;
    insert into modus_alerts.jobs(owner_id,event_key,kind,consent_at,state)
      values(p_owner,'manual-test:'||gen_random_uuid(),'test',now(),'claimed') returning * into job;
  end if;
  return jsonb_build_object('id',job.id,'sid',job.sid,'state',job.state);
end $$;
revoke all on function public.owner_sms_check(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.owner_sms_check(uuid,text,boolean) to service_role;
