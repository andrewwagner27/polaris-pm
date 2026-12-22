-- Simulated January 2027 on the full production migration chain (tests/db/full-chain-up.sh). LOCAL ONLY: it replaces
-- a2_today() to move the clock, so it refuses to run on any database but the local modus_e2e. Made-up tenants only.
do $$ begin if current_database() <> 'modus_e2e' then raise exception 'local test database only'; end if; end $$;
\set ON_ERROR_STOP 1
create or replace function public.sim_day(d date) returns void language plpgsql as $f$
begin execute format('create or replace function public.a2_today() returns date language sql stable as $x$ select %L::date $x$', d); end $f$;
create or replace function pg_temp.owe(n text) returns text language sql as $f$
  select format('%-12s payable=%s total=%s pending=%s past_due=%s', n, (r->>'payable_cents'), (r->>'total_payable_cents'), (r->>'pending_cents'), (r->>'past_due_cents'))
  from (select a2_pay_rent_internal(id) r from tenants where name = n) x $f$;
create or replace function pg_temp.tid(n text) returns uuid language sql as $f$ select id from tenants where name=n $f$;
create or replace function pg_temp.lid(n text) returns uuid language sql as $f$ select lease_id from lease_tenants where tenant_id=(select id from tenants where name=n) $f$;
create or replace function pg_temp.uid(n text) returns uuid language sql as $f$ select unit_id from tenants where name=n $f$;

\echo '== Dec 1: December paid by everyone (as in production)'
select sim_day('2026-12-01');
insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, paid_at, source, category, origin)
select lt.tenant_id, l.unit_id, l.id, tc.amount_cents, 'paid', '2026-12-01T15:00Z', 'ach', 'Rent', 'tenant_pay_rent'
from tenant_charges tc join leases l on l.id=tc.lease_id
join lateral (select tenant_id from lease_tenants where lease_id=l.id order by tenant_id limit 1) lt on true
where tc.period='2026-12';

\echo '== Dec 19-22: morning job creates rent 31 days ahead (run 4 times)'
begin; set local role service_role;
select count(*) filter (where outcome='created') created from a2_generate_charges('2027-01-19');
select count(*) filter (where outcome='created') created from a2_generate_charges('2027-01-20');
select count(*) filter (where outcome='created') created from a2_generate_charges('2027-01-21');
select count(*) filter (where outcome='created') created from a2_generate_charges('2027-01-22');
commit;
\echo 'January Rent charges per lease (expect 1 each):'
select u.unit_number, count(*), sum(tc.amount_cents) from tenant_charges tc join units u on u.id=tc.unit_id where tc.period='2027-01' group by 1 order by 1;

\echo '== Dec 22: Pay Rent opens'
select sim_day('2026-12-22');
select pg_temp.owe(n) from unnest(array['Maya Shared','Noah Shared','Sam Solo','Ava Three','Dee Couple','Fay Original']) n;

\echo '== Dec 28: Maya pays $1,500 early online (pending), Noah must see 0'
select sim_day('2026-12-28');
insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, stripe_payment_intent_id, source, category, origin)
values (pg_temp.tid('Maya Shared'), pg_temp.uid('Maya Shared'), pg_temp.lid('Maya Shared'), 150000, 'pending', 'pi_sim_maya', 'ach', 'Rent', 'tenant_pay_rent');
select pg_temp.owe(n) from unnest(array['Maya Shared','Noah Shared']) n;
\echo '== Dec 31: Maya settles'
select sim_day('2026-12-31');
update payments set status='paid', paid_at='2026-12-31T15:00Z' where stripe_payment_intent_id='pi_sim_maya';

\echo '== Jan 2: landlord records Sam $1,200 cash (Record payment: no lease_id)'
select sim_day('2027-01-02');
insert into payments (tenant_id, unit_id, category, amount_cents, paid_at, source, status)
values (pg_temp.tid('Sam Solo'), pg_temp.uid('Sam Solo'), 'Rent', 120000, '2027-01-02T12:00:00Z', 'cash', 'paid');
\echo '== Jan 2: landlord records Ben (co-tenant of Ava/Cal) $1,800 Zelle, no lease_id'
insert into payments (tenant_id, unit_id, category, amount_cents, paid_at, source, status)
values (pg_temp.tid('Ben Three'), pg_temp.uid('Ben Three'), 'Rent', 180000, '2027-01-02T12:00:00Z', 'zelle', 'paid');
\echo '== Jan 3: Dee pays $700 of $1,400 online, settles'
insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, paid_at, stripe_payment_intent_id, source, category, origin)
values (pg_temp.tid('Dee Couple'), pg_temp.uid('Dee Couple'), pg_temp.lid('Dee Couple'), 70000, 'paid', '2027-01-03T15:00Z', 'pi_sim_dee', 'ach', 'Rent', 'tenant_pay_rent');
\echo '== Jan 5: Fay pays $1,000 online, still processing'
select sim_day('2027-01-05');
insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, stripe_payment_intent_id, source, category, origin, created_at)
values (pg_temp.tid('Fay Original'), pg_temp.uid('Fay Original'), pg_temp.lid('Fay Original'), 100000, 'pending', 'pi_sim_fay', 'ach', 'Rent', 'tenant_pay_rent', '2027-01-05T15:00Z');
select pg_temp.owe(n) from unnest(array['Maya Shared','Noah Shared','Sam Solo','Ava Three','Cal Three','Dee Couple','Eli Couple','Fay Original','Gus Added']) n;
\echo 'Jan 5 reminder text: who is "rent due" (expect only Dee/Eli):'
select t.name, modus_alerts.rent_due(t.id) from tenants t where not coalesce(t.archived,false) order by 1;

\echo '== Jan 6: morning late-fee run (twice)'
select sim_day('2027-01-06');
begin; set local role service_role;
select tenant_name, outcome, rent_open_cents from a2_assess_late_fees() order by 1;
select tenant_name, outcome from a2_assess_late_fees() where outcome = 'late fee charged';
commit;
\echo 'Late fee charges (expect exactly one, on the Dee/Eli lease):'
select u.unit_number, tc.amount_cents, tc.lease_id is not null as lease_owned from tenant_charges tc join units u on u.id=tc.unit_id where a2_cat(tc.category)='late fee' order by 1;
select pg_temp.owe(n) from unnest(array['Dee Couple','Eli Couple','Fay Original']) n;

\echo '== Jan 7: Eli pays rest + fee in ONE Pay Rent payment ($750)'
select sim_day('2027-01-07');
insert into payments (tenant_id, unit_id, lease_id, amount_cents, status, paid_at, stripe_payment_intent_id, source, category, origin)
values (pg_temp.tid('Eli Couple'), pg_temp.uid('Eli Couple'), pg_temp.lid('Eli Couple'), 75000, 'pending', null, 'pi_sim_eli', 'ach', 'Rent', 'tenant_pay_rent');
select pg_temp.owe(n) from unnest(array['Dee Couple','Eli Couple']) n;
\echo 'pins written for Eli payment:'
select amount_cents from payment_application_pins where payment_id=(select id from payments where stripe_payment_intent_id='pi_sim_eli');
update payments set status='paid', paid_at='2027-01-09T15:00Z' where stripe_payment_intent_id='pi_sim_eli';
select sim_day('2027-01-09');
select pg_temp.owe(n) from unnest(array['Dee Couple','Eli Couple']) n;
\echo '== Jan 8: Fay''s ACH fails'
select sim_day('2027-01-08');
update payments set status='failed' where stripe_payment_intent_id='pi_sim_fay';
begin; set local role service_role;
select tenant_name, outcome from a2_assess_late_fees() order by 1;
commit;
select pg_temp.owe(n) from unnest(array['Fay Original','Gus Added']) n;
\echo 'Final late fees:'
select u.unit_number, count(*), sum(tc.amount_cents) from tenant_charges tc join units u on u.id=tc.unit_id where a2_cat(tc.category)='late fee' group by 1 order by 1;
\echo 'Balances (a2_tenant_balances) on Jan 8:'
select * from a2_tenant_balances(a2_today(), null, null);
\echo 'Posting exceptions (expect none):'
select code, count(*) from posting_exceptions where resolved_at is null group by 1;
