-- READ-ONLY: is January 2027 rent set up correctly? Run in the Supabase SQL editor any time before January 1.
-- Nothing is written. The morning job creates rent 31 days ahead, so January's charges should already exist.
-- Every result below should be EMPTY except query 1, which lists one row per lease.

-- 1. January rent per lease: expect exactly one Rent charge per current lease, at the contract amount.
select u.unit_number, (tc.amount_cents / 100.0)::numeric(12,2) as rent, count(*) as charges,
       (select string_agg(t.name, ', ' order by t.name) from lease_tenants lt join tenants t on t.id = lt.tenant_id where lt.lease_id = tc.lease_id) as household
  from tenant_charges tc join units u on u.id = tc.unit_id
 where tc.period = '2027-01' and a2_cat(tc.category) = 'rent' and tc.voided_at is null
 group by u.unit_number, tc.amount_cents, tc.lease_id order by u.unit_number;

-- 2. Problem: a lease with more than one January Rent charge (would bill twice).
select tc.lease_id, count(*) from tenant_charges tc
 where tc.period = '2027-01' and a2_cat(tc.category) = 'rent' and tc.voided_at is null
 group by tc.lease_id, tc.tenant_id having count(*) > 1;

-- 3. Problem: a current lease with no January Rent charge (tenants would see "nothing to pay"; no late fee either).
select l.id as lease_id, u.unit_number from leases l join units u on u.id = l.unit_id
 where l.start_date <= date '2027-01-01' and (l.end_date is null or l.end_date >= date '2027-01-01')
   and not exists (select 1 from tenant_charges tc where tc.lease_id = l.id and tc.period = '2027-01'
                    and a2_cat(tc.category) = 'rent' and tc.voided_at is null);

-- 4. Problem: more than one active Rent schedule on a lease or a unit (each one bills every month).
select coalesce(rc.lease_id::text, 'tenant ' || rc.tenant_id) as owner, count(*)
  from recurring_charges rc
 where a2_cat(rc.category) = 'rent' and lower(coalesce(rc.status, 'active')) = 'active'
   and (rc.end_date is null or rc.end_date >= date '2027-01-01')
 group by 1 having count(*) > 1;

-- 5. Problem: an active, non-archived tenant who is on no current lease. Rent you record by hand for them would not
--    reach their household's rent, so the household could still get a late fee on January 6.
select t.name, u.unit_number from tenants t left join units u on u.id = t.unit_id
 where not coalesce(t.archived, false) and coalesce(t.status, 'active') = 'active'
   and not exists (select 1 from lease_tenants lt join leases l on l.id = lt.lease_id
                    where lt.tenant_id = t.id and l.start_date <= date '2027-01-01'
                      and (l.end_date is null or l.end_date >= date '2027-01-01'));

-- 6. Problem: Rent charges for months before January still open (would trigger a late fee on the 6th).
select u.unit_number, tc.period, (o.open_cents / 100.0)::numeric(12,2) as still_open
  from a2_open_charges_internal(a2_today(), null) o join tenant_charges tc on tc.id = o.charge_id
  join units u on u.id = tc.unit_id
 where o.open_cents > 0 and tc.period < '2027-01' order by 1, 2;

-- 7. Problem: payments stuck in "pending" for more than 7 days (ACH normally settles in 3-5 business days).
select p.id, (p.amount_cents / 100.0)::numeric(12,2) as amount, p.created_at from payments p
 where lower(p.status) = 'pending' and p.created_at < now() - interval '7 days';

-- 8. Problem: payments that never reached the books.
select code, count(*) from posting_exceptions where resolved_at is null group by code;
