-- Run inside a local transaction after the SMS migrations. Roll back all fixtures.
DO $$
DECLARE
  resident uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  tid uuid := gen_random_uuid();
  second uuid := gen_random_uuid();
  phone text := '+16145550127';
BEGIN
  INSERT INTO auth.users(id,email) VALUES(resident,resident||'@example.invalid'),(other,other||'@example.invalid');
  INSERT INTO public.tenants(id,user_id,name,email,phone,status)
    VALUES(tid,resident,'Test Resident',resident||'@example.invalid','(614) 555-0127','active'),
          (second,other,'Other Resident',other||'@example.invalid','6145550128','active');
  ASSERT public.sms_destination(tid) IS NULL;
  PERFORM set_config('request.jwt.claims',json_build_object('sub',resident,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.set_my_sms_consent(second,true,'6145550128','tenant-settings');
    RAISE EXCEPTION 'Cross tenant opt-in accepted';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  PERFORM public.set_my_sms_consent(tid,true,'6145550127','onboarding');
  RESET ROLE;
  ASSERT public.sms_destination(tid) = phone;
  UPDATE public.tenants SET phone='6145550127' WHERE id=second;
  ASSERT public.sms_destination(tid) IS NULL;
  UPDATE public.tenants SET phone='6145550128' WHERE id=second;
  PERFORM public.sms_record_opt_out(phone);
  ASSERT public.sms_is_opted_out(phone);
  ASSERT public.sms_destination(tid) IS NULL;
  PERFORM public.sms_record_opt_in(phone);
  ASSERT NOT public.sms_is_opted_out(phone);
  ASSERT public.sms_destination(tid) IS NULL;
  PERFORM public.set_my_sms_consent(tid,true,phone,'tenant-settings');
  ASSERT public.sms_destination(tid) = phone;
  SET LOCAL ROLE authenticated;
  UPDATE public.tenants SET phone='6145550129' WHERE id=tid;
  RESET ROLE;
  ASSERT public.sms_destination(tid) IS NULL;
  ASSERT (SELECT count(*) FROM public.sms_consent_events WHERE tenant_id=tid)=4;
  ASSERT NOT has_function_privilege('authenticated','public.sms_record_opt_in(text)','execute');
  ASSERT NOT has_function_privilege('anon','public.sms_destination(uuid)','execute');
  ASSERT has_function_privilege('service_role','public.sms_destination(uuid)','execute');
  INSERT INTO public.messages(tenant_id,sender_id,recipient_id,body,source,sms_request_key,sms_delivery_status)
    VALUES(tid,resident,other,'Synthetic SMS','sms','test-slot','pending');
  UPDATE public.messages SET sms_message_sid='SM'||tid, sms_delivery_status='queued' WHERE tenant_id=tid;
  BEGIN
    INSERT INTO public.messages(tenant_id,sender_id,recipient_id,body,source,sms_request_key,sms_delivery_status)
      VALUES(tid,resident,other,'Duplicate','sms','test-slot','pending');
    RAISE EXCEPTION 'Duplicate request allowed after SID was recorded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
