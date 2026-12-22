-- READ-ONLY: which STAGED_* migrations does this database have?
-- Run in the Supabase SQL editor (production) or with psql. One SELECT, nothing is written.
-- The STAGED_ prefix stays on files after they are applied, so the file name says nothing about production.
-- Each row tests for something only that migration leaves behind (a function, column, grant or text in a
-- function body). Later migrations edit those functions in place, so the markers survive them.
-- applied = true / false; NULL means a prerequisite object is missing (treat as not applied).
with fn as (
  select p.oid, p.oid::regprocedure::text as sig, replace(pg_get_functiondef(p.oid), E'\r', '') as def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'modus_alerts') and p.prokind = 'f'
),
d as (select sig, def from fn)
select m.migration, m.applied from (values
  ('STAGED_20261201100000_messages_record_integrity (NOT part of any release)',
     exists (select 1 from information_schema.columns where table_schema='public' and table_name='messages' and column_name='is_ai_message')),
  ('STAGED_20261203000000_co_tenant_ledger_receipts',
     (select bool_or(def like '%lt2.tenant_id <> v_t%') from d where sig = 'a2_tenant_ledger(uuid)')),
  ('STAGED_20261203000100_acquire_payment_token_fix',
     to_regprocedure('public.acquire_payment_token(uuid,text)') is null
     and to_regprocedure('public.acquire_payment_token(uuid,text,uuid)') is not null
     and not has_function_privilege('anon', 'public.acquire_payment_token(uuid,text,uuid)', 'execute')),
  ('STAGED_20261208000000_lease_households',
     to_regprocedure('public.lease_current_for_tenant(uuid)') is not null and to_regclass('public.shared_documents') is not null),
  ('STAGED_20261214000000_manager_ticket_updates',
     (select bool_or(def like '%is_manager_for((SELECT u.property_id FROM units u WHERE u.id = OLD.unit_id))%') from d
       where sig = 'protect_maintenance_request_columns()')),
  ('STAGED_20261214120000_manager_documents',
     exists (select 1 from pg_proc where proname = 'is_my_manager_document')),
  ('STAGED_20261214180000_repair_photos',
     exists (select 1 from pg_proc where proname = 'is_manager_for_request')),
  ('STAGED_20261214200000_manager_lease_files',
     exists (select 1 from pg_proc where proname = 'is_manager_for_tenant_folder')),
  ('STAGED_20261218120000_pay_rent_early',
     (select bool_or(def like '%v_today + 10%') from d where sig = 'a2_pay_rent_internal(uuid)')),
  ('STAGED_20261218200000_alert_rules',
     exists (select 1 from pg_proc where proname = 'modus_tenant_texts') and exists (select 1 from pg_proc where proname = 'modus_owner_alert')),
  ('STAGED_20261219120000_owner_alert_checkbox',
     (select bool_or(def like '%where owner_id=cfg.owner_id returning * into cfg%') from d where sig = 'modus_alert_preferences(text)')),
  ('STAGED_20261219200000_owner_activity_texts',
     (select bool_or(position($x$mode='owner' and k like 'owner\_%'$x$ in def) > 0) from d
       where sig = 'modus_alerts.enqueue(text,text,uuid,uuid,uuid)')),
  ('STAGED_20261219220000_late_fee_fixes',
     (select bool_or(def like '%e.tenant_id = r.t OR%' and def not like '%Flag eviction watch on tenant%') from d
       where sig = 'a2_assess_late_fees_at(date,boolean)')),
  ('STAGED_20261219230000_prepaid_last_month_rent',
     exists (select 1 from gl_accounts where code = '2150')),
  ('STAGED_20261220000000_pay_all_charges',
     exists (select 1 from pg_proc where proname = 'a2_pin_pay_rent')),
  ('STAGED_20261220010000_rent_text_on_the_5th',
     (select bool_or(def like '%public.a2_today()-4%') from d where sig = 'modus_alerts.rent_due(uuid)')),
  ('STAGED_20261220150000_close_public_charge_list',
     not has_function_privilege('anon', 'public.a2_open_charges_internal(date,uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.a2_open_charges_internal(date,uuid)', 'execute')),
  ('STAGED_20261220151000_post_old_extra_payments',
     (select bool_or(def like '%''pet rent''%') from d where sig = 'a1_payment_account(text)')),
  ('STAGED_20261220152000_vendor_pin_lockout',
     exists (select 1 from information_schema.columns where table_schema='public' and table_name='maintenance_requests' and column_name='vendor_pin_failures')),
  ('STAGED_20261221120000_lock_saved_banks',
     not has_table_privilege('authenticated', 'public.tenant_payment_methods', 'insert')),
  ('STAGED_20261223010000_property_bills',
     to_regclass('public.property_bills') is not null),
  ('STAGED_20261223020000_bill_texts',
     to_regprocedure('public.modus_owner_bill_alert(text)') is not null),
  ('STAGED_20261223000000_payments_landlord_only_writes',
     exists (select 1 from pg_trigger where tgname = 'payments_landlord_only_writes')),
  ('STAGED_20261221121000_cap_ticket_texts',
     (select bool_or(def like '%hashtextextended(unit::text,90)%') from d where sig = 'modus_alerts.enqueue(text,text,uuid,uuid,uuid)'))
) as m(migration, applied)
order by m.migration;
