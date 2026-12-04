# Modus PM: overnight reliability and QA report (Dec 3, 2026)

Branch `claude/modus-overnight-qa-wzbixh`: 11 commits on top of `579a845`, nothing merged or deployed.
**The push to GitHub failed (403: Claude's GitHub access isn't linked).** The work is in this folder:
`modus-overnight-qa.bundle` (git bundle) and `patches/` (`git am`-ready).

## Executive summary

The shared-lease payment protections hold on a real Postgres database. Twenty concurrent co-tenant payment
attempts produced exactly one payment slot. Pending, failed, settled, and ACH-return flows all leave the
correct balance, and income is posted once.

I found and fixed (or staged) **14 defects**. The most important:

1. **Online pay is broken for tenants without a lease row** (a PostgREST function-overload error), and
   **any signed-in user could call `acquire_payment_token`**. Fix staged as a migration; **needs your approval**.
2. **The non-paying co-tenant's balance stays at $1,500 after the other tenant's payment settles.**
   Fix staged as a migration; **needs your approval**.
3. **Two monthly cron jobs ran unauthenticated if `CRON_SECRET` was unset.** These are late-rent
   reminders and the **autopay ACH debit**. Now fail closed.
4. **Autopay would debit both co-tenants $1,500 each** on a shared lease. It's latent, since nothing in the
   app turns autopay on yet. Autopay now skips shared leases.
5. **Duplicate Stripe webhook deliveries re-sent receipt emails/SMS.** Events that arrive before the payment
   row exists were silently dropped. Both fixed.
6. Several screens showed **false "$0", "Balance due", "No documents", or endless "Loading…"** when data
   failed to load or a co-tenant's payment was processing. All fixed.

## Completed improvements

| # | Problem | Cause | Change | Verification |
|---|---|---|---|---|
| 1 | Co-tenant who didn't pay still sees $1,500 after the payment settles | `a2_tenant_ledger` only counted the viewer's own receipts | STAGED migration `20261203000000`: includes lease-mates' receipts ("Paid by …") | Real Postgres: fails on prod schema, passes with migration |
| 2 | Pay Rent fails for tenants with no lease row; lease tokens never expire; anon/authenticated can call the token function | Two overloads → PGRST203; expiry only per tenant; default EXECUTE grants | STAGED migration `20261203000100`: one function, expires by tenant or lease, service-role only | Real Postgres plus real PostgREST (overload error reproduced, then gone) |
| 3 | Duplicate receipt emails/SMS on webhook redelivery; early events dropped | Handler didn't distinguish "already paid" or "row missing" | `stripe-events.js`: returns "already paid"; throws so Stripe retries when the row is missing | 4 regression tests (fail on old code) |
| 4 | Landlord pages showed $0 or "Balance due" instead of "Unavailable" or "Processing"; co-tenant payments missing from history | Errors treated as empty; pending logic duplicated 3×; history only by tenant | Shared `pendingByObligation`; error states; lease-wide history | Unit tests plus fake-backend walkthrough; the `.or()` filter checked on real PostgREST |
| 5 | Bank-link window closed → "Connecting to your bank…" forever | Cancel/failed statuses unhandled | Clear message, back to idle | Code and lint only (the fake Stripe can't drive this UI) |
| 6 | Tenant Activity says "$1,500 Amount due" while Home says "Processing" | Activity ignored pending | Activity uses the same Pay Rent figures | Walkthrough, desktop and mobile |
| 7 | Account load failure → empty dashboard, "No documents yet", endless Loading | `useTenant` treated errors as signed out | Explicit "couldn't load" states | Walkthrough with simulated auth and table failures |
| 8 | Landlord tenant detail: "Balance due" during a co-tenant's payment; "Balance not tracked" while loading | Used raw standing | Same pending-aware standing as the Tenants list | Walkthrough |
| 9 | `late-rent-reminder` / `autopay-collect` open to anyone if `CRON_SECRET` unset | `if (secret && …)` check | Fail-closed `hasCronSecret` | Tests (old code reached Supabase/Stripe; now 401) |
| 10 | Autopay could double-debit a shared lease | No per-lease slot; rows lacked `lease_id` | Skip shared leases and lookup failures; record `lease_id` | Tests (fail on old code) |
| 11 | AI told "$1,500 past due" while a co-tenant's payment was processing; couldn't see co-tenant payments | Ledger `past_due_cents` doesn't net out pending; records only by tenant | States the processing payment; records cover the lease, with payer labelled | Unit tests |
| 12 | Previous user's cached tenant profile could show after a session expired | Cache cleared only on explicit sign-out | Cleared on SIGNED_OUT and before sign-in | Source test plus walkthrough |
| 13 | Legal-hold endpoint returned a generic 500 instead of "migration required" | PostgREST uses PGRST205, not 42P01 | Accept both codes | Syntax/tests only |
| 14 | Wallet said ACH takes "2–3 business days" | Copy inconsistent with the Pay screen | "3–5 business days" | Walkthrough |

## Verification results

- `npm test`: **1097/1097 pass** (baseline was 1072).
- `npm run test:db` (new, real Postgres 16): **13/13 pass** with the staged migrations. On the
  production-equivalent schema, **4 fail**; those are defects 1–2 above.
- `npm run build`: OK. Function budget is **7/12** (no endpoints added). No test data or credentials in `dist/`.
- Lint: no new problems. The 157 baseline problems are pre-existing.
- Walkthrough with a fake backend, all tenant and landlord routes at 1280px and 390px: no horizontal overflow,
  and no page errors except a fake-Stripe harness artifact.

## Verified vs. implemented-but-unverified vs. blocked

- **Verified on a real database:** lease uniqueness under 20-way concurrency; pending, failed, settled, and
  returned balances; single income posting; staged migrations 1–2; service-role-only privileges; ledger isolation.
- **Verified by tests or walkthrough against a fake backend (not a real backend):** items 3, 4, 6–12, 14.
- **Implemented, not exercised end to end:** item 5 (bank-link cancel) and item 13.
- **Economics: correct in code, not exercised against Stripe.** Destination charge,
  `application_fee_amount = round(5%)` = $75, landlord transfer $1,425, no `on_behalf_of`. So Modus is the
  merchant of record and Stripe's ACH fee (0.8%, capped at $5) comes out of Modus's $75 (about $70 net).
- **Blocked:**
  - Real Stripe test-mode E2E: no test keys, and `api.stripe.com` is not reachable from this environment.
  - Read-only production reconciliation of Jaida's payment: no production Supabase/Stripe access here.
    **Nothing in production was touched.**
  - GitHub push.

## Production status

Unchanged. No migrations applied, no deploys, no credentials rotated, no messages sent, no payments created.

## Changes awaiting your approval

1. **Merge the branch.** Fetch from the bundle:
   `git fetch overnight-handoff/modus-overnight-qa.bundle claude/modus-overnight-qa-wzbixh:overnight`.
   Or reconnect GitHub (claude.ai/connect-github) and I can push it and open a PR.
2. **Before deploying:** confirm `CRON_SECRET` is set in Vercel Production. Without it, all three crons
   now return 401 instead of running open.
3. **Migrations (apply in order, after review):**
   - `supabase/migrations/STAGED_20261203000000_co_tenant_ledger_receipts.sql`: fixes the co-tenant balance.
   - `supabase/migrations/STAGED_20261203000100_acquire_payment_token_fix.sql`: fixes Pay Rent for tenants
     without a lease and locks down the token function.

   Both are `CREATE OR REPLACE` / grant changes with no data changes. Run `npm run test:db` first.
   The earlier packages (`migrations/0001b`, `0002`, `0003`, `0004`) remain unapplied. They aren't needed
   for the pilot, and the features that depend on them stay hidden or fail closed.
4. **Rotate the exposed webhook signing secret** (zero downtime; the code accepts multiple signatures):
   1. Stripe Dashboard (live mode) → Developers → Webhooks → select the endpoint whose secret was exposed
      → **Roll secret** → choose an expiry for the old secret (e.g. 24 hours).
   2. Copy the new `whsec_…` and set it where that endpoint delivers:
      - Vercel `/api/stripe-webhook`: Vercel → Settings → Environment Variables → `STRIPE_WEBHOOK_SECRET`
        (Production only) → redeploy.
      - Supabase Edge `stripe-webhook`: run `supabase secrets set STRIPE_WEBHOOK_SECRET=…` (platform endpoint)
        or `STRIPE_CONNECT_WEBHOOK_SECRET=…` (Connect endpoint).
   3. In Stripe, open the endpoint and confirm new deliveries return 2xx. Resend one recent event as a check.
   4. Let the old secret expire, or expire it now. Make sure the test-mode secret used locally is a
      different value and never the live one.
5. **Optional read-only check:** confirm tenants can't change their own role. Run in the SQL editor:
   `select polname, polcmd, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid) from pg_policy where polrelid = 'public.profiles'::regclass;`.
   No UPDATE policy for `authenticated`, or a WITH CHECK that pins `role`, is the safe answer.

## Remaining issues (not fixed)

- No code path creates `leases`/`lease_tenants` rows for newly added tenants. Those tenants fall back to
  per-tenant obligations. This is a product decision for adding new co-tenants.
- When the legal-hold toggle fails, it reverts without an explanation. The feature is hidden until migration 0003.
- `useTenant` refetches the profile on each screen mount, behind a 5-minute cache. It's acceptable for 12
  units, so no change was made.
- Jaida's production payment still needs reconciling in the Stripe and Supabase dashboards (blocked here).
