# Release package: overnight reliability fixes

PR **#11** (draft): `claude/modus-overnight-qa-wzbixh` → `main`. `main` is unchanged since the branch point
(`579a845`), so there were no conflicts and every existing production financial fix is preserved as-is.

## Final verification (branch head)
- `npm test`: **1097/1097**.
- `npm run test:db` (real Postgres 16): **13/13** with the staged migrations. On the production-equivalent
  schema, 4 fail; those are exactly the two defects the migrations fix.
- `npm run build`: OK. Functions **7/12**. No test data in `dist/`.
- Migrations, tested locally: apply → rollback restores **byte-identical** definitions and grants, and re-applying is idempotent.

## Blocked here (no production access in this session)
- **CRON_SECRET (item 4).** Check it without revealing the value:
  `vercel env ls production | grep CRON_SECRET`, or Vercel → Project → Settings → Environment Variables →
  filter "CRON_SECRET" (Production column ticked).
- **Jaida reconciliation (item 6).** Run `tenant-portal/supabase/migrations/PREFLIGHT_STAGED_20261203.sql`
  in the Supabase SQL editor. It's read-only: the transaction is READ ONLY and ends in ROLLBACK. Then
  compare section 6 with the PaymentIntent in the Stripe Dashboard:
  - amount: $1,500.00
  - `application_fee_amount`: $75.00
  - transfer destination: the landlord's `acct_…`
  - `metadata.tenant_id`: Jaida's tenant id
  - status
  
  Expect one `payments` row for that PI, with `lease_id` = the Unit 12 lease, status `pending` (processing)
  or succeeded/paid (settled), and fee 7500. Expect no `pending` token for the lease, and $0 payable for both
  tenants while the payment is pending or settled. Send me the output and I'll reconcile it.

## Migration approval package
Both migrations are function-only: no table, column or data changes. Neither reads or writes Jaida's
payment row. No backfill is needed.

| Order | File | What changes | Who is affected |
|---|---|---|---|
| 1 | `STAGED_20261203000100_acquire_payment_token_fix.sql` | Drops the 2-arg overload. One 3-arg function expires stale tokens by tenant or lease. EXECUTE goes to service_role only (removed from PUBLIC/anon/authenticated). | Pay Rent works again for tenants with no lease row. Removes public access to the token function. `create-payment-intent` is unchanged. |
| 2 | `STAGED_20261203000000_co_tenant_ledger_receipts.sql` | `a2_tenant_ledger` also lists Rent receipts from lease-mates ("Paid by …"). This matches how `a2_applications` already allocates. | Only shared leases: the non-paying co-tenant's Activity/Home balance drops to $0 once the payment settles. |

**Compatibility.** The preflight compares production function fingerprints with the repo. Expected values:
- `a2_tenant_ledger(uuid)`: `d1dc7a4a…`
- `acquire_payment_token(uuid,text)`: `248153c2…`
- `acquire_payment_token(uuid,text,uuid)`: `c7628f4b…`

It also checks the dependencies, lists any pending tokens (expected: none, or only abandoned ones), and lists
shared leases. **If any fingerprint differs, stop and don't apply.**

**Authorization.**
- Token function: callable only by service_role (the Edge Function). Authorization is unchanged otherwise.
- Ledger: same `a2_can_see_tenant` check. A tenant sees only their lease-mates' Rent receipts: amount, date
  and name, with no bank details.

**Steps (after you approve):**
1. **Backup.** Supabase → Database → Backups: confirm today's backup exists, or take one (`pg_dump` of the
   `public` schema is enough). The ROLLBACK files are the faster undo.
2. Run the PREFLIGHT script and check every result.
3. Apply migration 1, then migration 2, in the SQL editor. Each is a single transaction.
4. Re-run PREFLIGHT query 1 and compare with the expected post-deploy fingerprints at the bottom of the file:
   - `acquire_payment_token(uuid,text)` no longer exists.
   - The 3-arg function's ACL is `postgres` and `service_role` only.
5. **Rollback, if needed:** run `ROLLBACK_STAGED_20261203000000…sql` and/or `ROLLBACK_STAGED_20261203000100…sql`.
   Order doesn't matter; each restores the exact prior definition and grants.

## App deployment (after you approve)
1. Confirm `CRON_SECRET` is set in Vercel Production. Without it, all three crons return 401.
2. Mark PR #11 ready and merge it. Vercel deploys `main`.
3. Supabase Edge Functions: `supabase functions deploy stripe-webhook`. This deploys the shared
   `stripe-events.js` duplicate-receipt fix. No other Edge Function changed.
4. Smoke test as the landlord: Home, Tenants, Unit 12 detail, Financials. As a test tenant: Home, Activity, Pay.
   Don't create payments.
5. Rollback: revert the merge commit in Vercel ("Promote" the previous deployment) and redeploy the previous Edge Function.

## Rotate the exposed Stripe webhook signing secret
Zero downtime: both handlers accept multiple `v1` signatures.
1. Stripe Dashboard (**live**) → Developers → Webhooks → the exposed endpoint → **Roll secret**. Set the old
   secret to expire in 24 hours.
2. Set the new `whsec_…` where that endpoint delivers:
   - Vercel `/api/stripe-webhook`: `STRIPE_WEBHOOK_SECRET` (Production) → redeploy.
   - Supabase Edge `stripe-webhook`: `supabase secrets set STRIPE_WEBHOOK_SECRET=…` (platform endpoint) or
     `STRIPE_CONNECT_WEBHOOK_SECRET=…` (Connect endpoint).
3. In Stripe, check that new deliveries return 2xx, then **Resend** one recent event (it's idempotent).
4. Expire the old secret, or let it lapse. Keep local and test environments on a **test-mode** secret only.

## Requires your approval
1. Merging PR #11 and deploying (Vercel + the `stripe-webhook` Edge Function).
2. Applying the two migrations to production, in the order above, after the preflight passes.
3. Rotating the webhook secret (you perform it).

Before you approve, please confirm:
- `CRON_SECRET` is set in Vercel Production.
- The preflight and Jaida reconciliation output.
