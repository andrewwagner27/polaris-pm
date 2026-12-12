# Clifton Manor tenant rollout checklist

Work top to bottom. Don't invite anyone until sections 1–3 are complete.
Every SQL block is read-only: run it in the Supabase SQL editor. Nothing here writes to production.

## 1. Jaida's payment (Unit 12)
- [ ] Check the PaymentIntent in the Stripe Dashboard: status **Succeeded**, amount $1,500.00,
  application fee $75.00, destination is the owner's `acct_…`.
- [ ] Check that Modus updated by itself, with nobody editing anything:
  ```sql
  select status, amount_cents, platform_fee_cents, stripe_application_fee_cents, stripe_transfer_destination,
         lease_id, paid_at, created_at
  from payments where stripe_payment_intent_id = '<pi_… from Stripe>';
  ```
  - Expect exactly **one** row with `status = 'paid'`, `paid_at` set and `lease_id` = the Unit 12 lease.
  - If it still says `pending` after Stripe says Succeeded, look in Stripe → Developers → Webhooks → endpoint → **Recent deliveries**:
    - A non-2xx delivery means the handler refused it, and Stripe will keep retrying.
    - **Resend** the event once the cause is fixed. The handler is idempotent.
- [ ] Log in as Jaida, then as Alisia: both Home screens should say **"You're paid up"**.
  - If Alisia (who didn't pay) still shows $1,500, the co-tenant ledger migration is missing. See section 2.

## 2. Deploy and verify the approved fixes (PR from `claude/modus-overnight-qa-wzbixh`)
Full detail, including dependencies and rollback, is in `RELEASE_MANIFEST.md`.
Before step 1, run the read-only relationship query in `RELEASE_MANIFEST.md` §6 and confirm:
- it returns five rows (including `maintenance_requests → units`);
- `VITE_ALLOW_QA_LANDLORD` is not set in Vercel Production.

Deploy in this order. Each step was verified locally against the schema of the previous step.
1. [ ] **Edge Functions**:
   - `supabase functions deploy create-payment-intent`: the P0 overpayment fix and the applicable lease after renewal;
   - `supabase functions deploy stripe-webhook`: a late failure can no longer overwrite a success.
   - `supabase functions deploy reconcile-payment`: it uses the same shared webhook logic.
2. [ ] **Vercel app**: merge the PR. It brings:
   - the Home fix, household messages, documents and the Lease panel;
   - `api/stripe-webhook.js`;
   - household email notifications (`api/notify`: `management_message`, `ticket_status`, `landlord_comment`);
   - AI reply privacy (`api/classify-and-route.js`).

   It needs the existing `RESEND_API_KEY` and `LANDLORD_EMAIL`, and no new environment variables.
   It also brings the feature-freeze cleanup:
   - the display-only notification switches are hidden on Account;
   - assistant chats are labelled "Not shared with your household" (management can still see them).
   The app works with or without step 4: each new screen falls back to today's behaviour.
3. [ ] If not already applied, the two financial migrations from `overnight-handoff/RELEASE_APPROVAL.md`
   (`STAGED_20261203000100…`, `STAGED_20261203000000…`), after their PREFLIGHT.
4. [ ] **Migration `STAGED_20261208000000_lease_households.sql`**. It covers:
   - the applicable lease;
   - shared maintenance;
   - the lease conversation;
   - shared documents;
   - lease actions;
   - one Rent schedule per lease.

   Its preconditions stop it if production differs. The rollback file is alongside it.
   `STAGED_20261201100000_messages_record_integrity` is NOT part of this release.
5. [ ] Smoke test as the landlord and as one tenant: Home shows the real amount, not "Balance unavailable"; Account has no notification switches. Don't pay.

Check which migrations production has (read-only):
```sql
select proname, md5(pg_get_functiondef(oid)) from pg_proc
 where proname in ('a2_tenant_ledger','acquire_payment_token','a2_pay_rent_internal','wp1_my_lease_tenant_ids','wp1_tenant_owns_request','lease_current_for_tenant','lease_renew');
select count(*) filter (where pronargs = 2) as old_token_overload from pg_proc where proname = 'acquire_payment_token';
```
- `lease_current_for_tenant` and `lease_renew` exist → `STAGED_20261208000000_lease_households` is applied.
- `old_token_overload = 0` → the token fix is applied.

## 3. Confirm the policies the repo cannot show (read-only)
These tables' tenant policies were created before the repo existed. Their behaviour decides co-tenant privacy.
```sql
select tablename, policyname, cmd, roles, qual, with_check from pg_policies
 where tablename in ('messages','tenant_payment_methods','maintenance_requests','conversations','tenants')
 order by tablename, policyname;
```
- [ ] **tenant_payment_methods**: tenants may read and write only rows whose `tenant_id` is their own record.
  - Any `true`, unit-wide or property-wide condition is a **P0**. A co-tenant could see, and then charge, a lease-mate's bank account.
- [ ] **messages**: tenant SELECT only where `tenant_id` is their own record (each co-tenant has a private thread).
- [ ] **maintenance_requests**: no `anon` policy (the vendor portal uses the service role).

## 4. Leases and rent: one lease per occupied unit, every co-tenant on it
After step 2.4, use Landlord → Tenants → a tenant → **Lease** tab. From there you can:
- create the lease;
- add a tenant of the unit, or invite a new co-tenant;
- remove someone;
- change dates;
- renew;
- end the lease;
- upload shared documents.

Adding a person never changes the rent. Leases were backfilled once on 2026-12-01, so anyone added to a unit afterwards must be added in the panel.

Household readiness, one row per unit (read-only):
```sql
select u.unit_number,
       count(t.id) filter (where coalesce(t.archived,false)=false)                                          as current_tenants,
       count(t.id) filter (where coalesce(t.archived,false)=false and lease_current_for_tenant(t.id) is null) as not_on_a_lease,
       count(distinct lease_current_for_tenant(t.id)) filter (where coalesce(t.archived,false)=false)        as distinct_current_leases,
       count(t.id) filter (where coalesce(t.archived,false)=false and coalesce(t.email,'')='')              as missing_email,
       (select count(*) from recurring_charges rc where rc.category ilike 'rent%'
          and rc.lease_id = (select lease_current_for_tenant(t2.id) from tenants t2 where t2.unit_id=u.id and coalesce(t2.archived,false)=false limit 1)
          and (rc.end_date is null or rc.end_date >= current_date))                                        as rent_schedules
from units u left join tenants t on t.unit_id = u.id
group by u.id, u.unit_number order by u.unit_number::int;
```
A unit is ready when `not_on_a_lease = 0`, `distinct_current_leases = 1`, `missing_email = 0` and `rent_schedules = 1`.
```sql
-- every active tenant and their lease (lease_id null = NOT on a lease → fix before inviting)
select u.unit_number, t.name, t.email, t.archived, lt.lease_id, l.start_date, l.end_date
from tenants t join units u on u.id = t.unit_id
left join lease_tenants lt on lt.tenant_id = t.id left join leases l on l.id = lt.lease_id
where coalesce(t.archived,false) = false order by u.unit_number::int, t.name;

-- recurring rent: must be ONE active Rent schedule per lease, stamped with lease_id, amount = contract rent
select u.unit_number, rc.tenant_id, rc.lease_id, rc.category, rc.amount, rc.start_date, rc.end_date
from recurring_charges rc join tenants t on t.id = rc.tenant_id join units u on u.id = t.unit_id
where rc.category ilike 'rent%' order by u.unit_number::int;

-- tenants who share an email (only ONE of them can ever log in)
select lower(email), count(*) from tenants where coalesce(archived,false)=false group by 1 having count(*) > 1;
```
- [ ] Every current tenant is on the lease. Fix it in the Lease panel ("Add a tenant of this unit").
- [ ] Each unit has **exactly one** Rent schedule with `lease_id` set, at the contract amount.
  - Rent added per tenant from the landlord screen has no `lease_id`. On a shared lease that bills twice ($3,000), or shows $0 to the other co-tenant.
- [ ] Every co-tenant has their **own** email address.
- [ ] Opening balances: anything owed from the previous system, and any prepaid credit, must be entered as a charge or a credit before invites.
  - Otherwise the first statement is wrong.
  - Deposits are **not** rent: don't enter a deposit as a payment.

## 5. Documents
- [ ] Lease panel → Shared documents → **Upload**:
  - each executed lease once, audience "Everyone on this lease";
  - property rules once, audience "Every household at Clifton Manor".
- [ ] Sign in as one member of the household: Documents shows it, and Open and Download both work.
- [ ] Leave legacy per-tenant lease PDFs as they are. Don't bulk-convert them, because some may be personal.
- [ ] Renter's insurance isn't tracked. Collect certificates by email.

## 6. Invite
- [ ] Invite **one** household first. Watch it complete onboarding (invite → password → unit → bank link → Home).
- [ ] Tell co-tenants:
  - Each person has their own login and their own bank account.
  - Rent is shared: one person can pay all of it, or each pays a part.
  - The balance updates for everyone once a payment settles (3–5 business days for ACH).
  - Maintenance requests **and messages to management** are shared with everyone on the lease (after step 2.4).
    - Questions to the AI assistant are not shared with the household. Management can still see them.
    - Earlier private messages stay private.
  - Everyone on the lease with a portal account gets an email when management sends a message, updates a request's status or comments on it. The email has a link to it.
- [ ] Before the first real message, send one test message to a household you control and check that the email arrives and the link opens. Don't use a real tenant's household.
- [ ] Don't create a second management/landlord account. Every landlord account sees **all** properties and tenants: there's no per-owner separation.
  - A hired property manager would see everything, including Financials and Stripe settings.

## 7. First month
- [ ] Before renewing any lease, check its balance in Financials and collect it first.
  - Unpaid charges on the old lease can't be paid in the portal after a renewal (known limitation, deferred to a separately reviewed change).
  - Don't void and re-enter legitimate charges to work around it. Follow up with the household outside the portal, and record any payment received with Record payment.
- [ ] Each day while ACH payments are processing:
  - Landlord → Financials should match the Stripe Dashboard.
  - No payment should stay `pending` more than 7 business days.
- [ ] Keep the previous property management system running until every tenant has paid once through Modus.
  Also wait until historical ledgers, deposits, documents and insurance records have been exported.
