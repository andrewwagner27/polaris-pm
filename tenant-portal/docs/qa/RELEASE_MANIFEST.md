# Modus PM release manifest: PR #14 (feature freeze, 2026-12-07)

> **Superseded (2026-12-22).** PR #14 and everything after it, through #63, are merged and deployed. For what is live, and the read-only check of which migrations production has, see `PRODUCTION_STATE.md`. This page is kept as the record of the PR #14 release.

Status: **ready for owner review. Nothing has been merged, deployed or applied.** Production was not reachable from the
environment that prepared this release, so every statement below about production is a check for the owner to run.

## 1. What is being released
- **PR:** #14, branch `claude/modus-overnight-qa-wzbixh` → `main`.
- **Final commit:** the head of that branch when it is approved. Record its SHA here when merging; deploy Edge Functions from the
  same SHA.
- **Scope:**
  - the co-tenant / lease household work;
  - the payment safety fixes (overpayment re-check, late-failure race);
  - household email notifications;
  - private assistant chats;
  - the feature-freeze cleanup: notification toggles hidden, accurate "Not shared with your household" labels, the renewal-balance limitation documented.
- **Not in this release:**
  - `STAGED_20261201100000_messages_record_integrity.sql` (older and unrelated: leave it unapplied);
  - any notification-preference system;
  - any change to cross-lease balances.

## 2. Required database migrations (in this order; owner approval needed for each)
| # | File | What it does | Rollback |
|---|---|---|---|
| M1 | `STAGED_20261203000100_acquire_payment_token_fix.sql` | One `acquire_payment_token(uuid,text,uuid)` with expiry, service-role only. Fixes PGRST203 for tenants with no lease and the anon-callable overload | `ROLLBACK_STAGED_20261203000100_…` |
| M2 | `STAGED_20261203000000_co_tenant_ledger_receipts.sql` | `a2_tenant_ledger` shows a co-tenant's payment on every member's ledger | `ROLLBACK_STAGED_20261203000000_…` |
| M3 | `STAGED_20261208000000_lease_households.sql` | Applicable lease (`lease_current_for_tenant`), shared maintenance, lease conversation (`messages.lease_id` + trigger), shared documents, lease RPCs, one Rent schedule per lease | `ROLLBACK_STAGED_20261208000000_…` (stops if shared documents exist) |

- Run `PREFLIGHT_STAGED_20261203.sql` (read-only) before M1/M2. Every fingerprint must match, or STOP.
- M3 checks its own preconditions and aborts without changing anything if any are missing:
  - functions `wp1_tenant_owns_request`, `wp1_my_property_ids`, `wp1_my_tenant_ids`, `is_landlord`, `a2_today`, `a2_cat`, `a2_pay_rent_internal`, `wp1_is_staff_user`;
  - table `lease_tenants` (from `20261201000000_lease_financial_boundary`);
  - `lease_current_for_tenant`, `shared_documents` and `message_reads` must not already exist;
  - `a2_pay_rent_internal` must still contain the reviewed `LIMIT 1` lease lookup that M3 patches.
- M1 and M2 don't touch `a2_pay_rent_internal`, so applying them doesn't affect M3's check.
- None of M1–M3 changes existing financial rows. M3 adds columns and tables and changes function bodies; existing messages keep `lease_id = NULL` (private).

## 3. Required Edge Function deployments (from the approved SHA)
- `create-payment-intent`: applicable lease, and the balance re-check once the payment slot is held (P0 overpayment fix).
- `stripe-webhook`: uses `_shared/stripe-events.js` (a late `payment_failed` can't overwrite a success).
- `reconcile-payment`: **also imports `_shared/stripe-events.js`**, so redeploy it too. Otherwise it keeps the old race-prone `markFailed`.
- No other Edge Function changed.

## 4. Environment variables
**No new variables.** The release uses only existing ones; confirm each is set (values never pasted anywhere):
- **Vercel:**
  - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` (household emails), `LANDLORD_EMAIL` (tenant-reply alerts);
  - `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (`api/stripe-webhook.js`);
  - `OPENAI_API_KEY` (assistant), `CRON_SECRET`;
  - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_STRIPE_PUBLISHABLE_KEY`.
- **Vercel must not have:** `VITE_ALLOW_QA_LANDLORD` in Production. It admits the test landlord email on the sign-in screen.
- **Supabase Edge secrets:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `ALLOWED_ORIGINS`.

## 5. Deployment sequence and compatibility at every stage
Each stage was run on the local stack (real Postgres + GoTrue + PostgREST, the real Edge Function under Deno, Stripe faked) with the new code against that stage's schema.

| Stage | Schema | New code works because | Verified locally |
|---|---|---|---|
| 0 | Production today (through `20261201…`) | n/a | n/a |
| 1 | Edge Functions deployed | `lease_current_for_tenant` missing → PGRST202 → falls back to the old single-membership lookup (same as `main`). `acquire_payment_token` call shape unchanged. The re-check uses `a2_pay_rent_internal`, present since `20261104`. | payment-concurrency 7/7 |
| 2 | App merged / Vercel | Every `lease_id` write is conditional on `lease_current_for_tenant` returning a lease, so nothing is written to a column that doesn't exist. Household emails fall back to the filer only. `select("*")` tolerates the missing column. | portal sweep 60/60 on the stage-0 schema |
| 3 | M1 + M2 | Same as stage 2. Fixes PGRST203 and co-tenant receipts. | payment-concurrency 7/7, payment-lifecycle 7/7, cotenant-signup 16/16 |
| 4 | M3 | Full behaviour | payment-concurrency 7/7, payment-lifecycle 7/7, cotenant-signup 16/16, shared-maintenance 12/12, lease-households 28/28, household browser 63/63, portal sweep 60/60 |

- At stages 0–2, the only failures are the features M2 and M3 deliver; nothing that works today breaks:
  - stage 0: payment-lifecycle 6/7, cotenant-signup 15/16 (co-tenant receipts, M2), shared-maintenance 7/12 (M3), lease-households 1/28 (M3);
  - stage 3: shared-maintenance 7/12, lease-households 1/28 (M3).
- **Dependencies:**
  - **Before Edge Functions:**
    - production has `a2_pay_rent_internal` returning `ledger_active` / `payable_cents`;
    - `payment_idempotency_tokens` exists;
    - the Edge secrets in §4 are set.
  - **Before the app:**
    - `RESEND_API_KEY` and `LANDLORD_EMAIL` are set in Vercel;
    - the `maintenance_requests → units` and `messages → tenants → units → properties` relationships exist (§6). The app already depends on the maintenance one today.
  - **Before M1/M2:** `PREFLIGHT_STAGED_20261203.sql` matches.
  - **Before M3:**
    - M1 is applied (otherwise tenants with no lease still hit PGRST203; M3 doesn't depend on it technically, but release in this order);
    - the precondition list in §2 is satisfied.
  - **Before invites:**
    - M3 is applied;
    - households are set up in the Lease panel (`ROLLOUT_CHECKLIST.md` §4).
- Recommended order: **Edge Functions → app → M1 → M2 → M3 → smoke test → household setup → first invite.**
  - Edge Functions go first so the overpayment re-check is live before anything else changes.
  - M1 can go first instead. The order of M1 and the code doesn't matter for compatibility.

## 6. Production verification (read-only; run from the owner's authorized environment)
**Required before treating maintenance or message notifications as production-ready.** The local fixture lacked the `maintenance_requests.unit_id → units` foreign key, and the test added one locally.

```sql
-- Relationships PostgREST needs for the notification embeds (expect one row each)
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid)
  from pg_constraint where contype = 'f' and (
    (conrelid = 'public.maintenance_requests'::regclass and pg_get_constraintdef(oid) ~ 'REFERENCES (public\.)?units\(') or
    (conrelid = 'public.maintenance_requests'::regclass and pg_get_constraintdef(oid) ~ 'REFERENCES (public\.)?tenants\(') or
    (conrelid = 'public.messages'::regclass            and pg_get_constraintdef(oid) ~ 'REFERENCES (public\.)?tenants\(') or
    (conrelid = 'public.tenants'::regclass             and pg_get_constraintdef(oid) ~ 'REFERENCES (public\.)?units\(') or
    (conrelid = 'public.units'::regclass               and pg_get_constraintdef(oid) ~ 'REFERENCES (public\.)?properties\('));
```
- Expect five rows.
- If `maintenance_requests → units` is missing, maintenance emails fail with 500. That's true today too: the embed predates this PR. Stop and decide on a separately reviewed FK migration; don't add it ad hoc.

Then, after each stage:
1. **After Edge Functions:**
   - Supabase dashboard → the three functions show the new deployment time;
   - no 5xx in their logs for 15 minutes;
   - don't start a payment.
2. **After the app:**
   - landlord and one tenant sign in;
   - Home shows the real balance (not "Balance unavailable");
   - Account shows no notification switches;
   - Messages shows the "Ask the assistant · not shared with your household" choice once M3 is in.
3. **After M1/M2:** checklist §2's query:
   - `old_token_overload = 0`;
   - `a2_tenant_ledger` fingerprint changed.
4. **After M3:**
   - `lease_current_for_tenant` and `lease_renew` exist;
   - `select count(*) from messages where lease_id is not null` = 0 immediately after (no backfill);
   - the landlord's Lease panel loads for a set-up unit.
5. **Emails:**
   - only to a test address you control, from a synthetic tenant on a synthetic unit;
   - never real tenants;
   - check Resend for exactly one email per member.

## 7. Tests run for this release (local; synthetic data; nothing sent anywhere)
- Unit and integration: `npm test` 1148/1148.
- DB: `test:db` 13/13.
- Production build: OK.
- Lint: no new errors in changed files.
- Stage results (each suite on a freshly built database): the table in §5.

## 8. Rollback (reverse order; each step independent)
- **M3:**
  - Run `ROLLBACK_STAGED_20261208000000_lease_households.sql`. It refuses if shared documents exist (so files aren't orphaned): remove them first, deliberately.
  - Messages keep their `lease_id` values. The app then treats every message as tenant-scoped again.
  - `a2_pay_rent_internal`'s lease lookup is restored.
- **M2 / M1:** their rollback files.
  - Rolling back M1 reintroduces the PGRST203 and anon-callable bugs. Only do it if M1 itself misbehaves.
- **App:** revert the merge in Vercel (redeploy the previous production deployment). Safe at any schema stage.
- **Edge Functions:** redeploy the previous version from the previous `main` SHA.
  - Rolling back `create-payment-intent` removes the overpayment re-check. Prefer leaving it in place unless it is the fault.
- **Never** roll back by editing payments, charges or ledger rows.

## 9. Outstanding manual checks (owner)
- [ ] Unit 12 (Jaida) payment: confirm in Stripe and Modus without touching it (`ROLLOUT_CHECKLIST.md` §1).
- [ ] `PREFLIGHT_STAGED_20261203.sql` output matches.
- [ ] §6 relationship query returns five rows.
- [ ] Which of `20261201000000` / `20261204000000` production already has (checklist §2 query).
- [ ] `VITE_ALLOW_QA_LANDLORD` absent from Vercel Production.
- [ ] Storage and RLS policies that the repo can't show (checklist §3).
- [ ] Household setup and opening balances per unit (checklist §4).
- [ ] No lease due to renew with a balance outstanding (renewal limitation: `FINAL_PRODUCTION_READINESS.md`, Release update §3).
- [ ] Safari / iOS spot check (only Chromium was tested).
- [ ] One synthetic email end-to-end to an address you control, before the first real invite.
