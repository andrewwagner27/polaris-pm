-- Separate, optional installation AFTER the dispatcher is deployed. Requires pg_cron,
-- pg_net and Vault. Set modus_alert_url to the exact HTTPS dispatch-alerts URL
-- and modus_alert_secret to the same random secret as ALERT_CRON_SECRET.
-- The URL and credential must be administered together. Do not log request headers.
do $$
begin
  if not exists(select from vault.decrypted_secrets where name='modus_alert_secret' and length(decrypted_secret)>=32)
    or not exists(select from vault.decrypted_secrets where name='modus_alert_url'
      and decrypted_secret ~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/dispatch-alerts$') then
    raise exception 'Missing dispatcher configuration';
  end if;
end $$;
select cron.schedule('modus-notifications','* * * * *',$job$
  select net.http_post(url:=u.decrypted_secret,
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||s.decrypted_secret),
    body:='{}'::jsonb,timeout_milliseconds:=50000)
  from vault.decrypted_secrets u cross join vault.decrypted_secrets s
  where u.name='modus_alert_url' and s.name='modus_alert_secret'
    and u.decrypted_secret ~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/dispatch-alerts$'
    and exists(select from modus_alerts.config where mode in ('pilot','live'));
$job$);
-- Stop with select cron.unschedule('modus-notifications');
