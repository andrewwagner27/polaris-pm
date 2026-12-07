# Overnight production readiness: 2026-12-07/08

> **Superseded by `FINAL_PRODUCTION_READINESS.md`.** D5, D7 and D8 are fixed there. The landlord browser-sweep result below was invalid: the harness never signed in. It has since been re-run correctly.

**Question:** can the remaining Clifton Manor tenants be onboarded once Jaida's payment settles?

## Verdict: CONDITIONAL GO
Go once the four conditions below are done. Until then, **NO-GO for inviting more households.**

1. **Deploy the P0 fix** (`create-payment-intent`) and the app fixes in this PR. Two of the defects found tonight are live in production:
   - co-tenants could together pay more than the lease owes;
   - most tenants' Home screens say "Balance unavailable".
2. **The co-tenant ledger migration is applied**, from the earlier release package (`STAGED_20261203000000`).
   Without it the co-tenant who didn't pay still sees $1,500 owed after the other's payment settles. Verified tonight both ways.
3. **Lease data is right before each invite:**
   - every co-tenant is on the lease;
   - there is one Rent schedule per lease;
   - every co-tenant has their own email.

   There's no screen for this; the checklist has the queries (`ROLLOUT_CHECKLIST.md` §4).
4. **Three read-only policy checks pass** (`ROLLOUT_CHECKLIST.md` §3). In particular, saved bank accounts must be readable only by their owner.
   I couldn't see production tonight, and the repo doesn't contain that policy.

Shared maintenance (`STAGED_20261208000000_lease_households`) is strongly recommended before inviting multi-tenant households. It isn't a safety blocker: without it, each co-tenant simply sees only their own requests.

| | Count |
|---|---|
| P0 found | 1. **Fixed** in this PR; needs deploy. |
| P1 found | 5 found: 2 fixed (1 deploy, 1 approval-gated migration), 3 open with operational workarounds |
| Unresolved rollout blockers | 4: the conditions above, all deploy, approve or verify steps; no code work outstanding |
| Defects fixed tonight | 4 (P0 co-tenant overpayment, P1 Home balance, P1 shared maintenance, P2 landlord rent-collected) |
| Deployment required before rollout | **Yes**: Edge Function `create-payment-intent` + Vercel app; migration `STAGED_20261208000000_lease_households` after approval |

## Current production status
**Not verified tonight.** This cloud session can't reach `getmodusam.com` or the Supabase project (the network policy denies both hosts), and it has no production credentials.
So the following were **BLOCKED**:
- Jaida's payment status;
- deployed versions;
- applied migrations;
- live policies;
- backups.

I didn't request access, because nobody was awake to approve it. The queries to run are in `ROLLOUT_CHECKLIST.md` §1–3.
- Repo state: `main` = `9ae500a`. Since PR #13 (`723060a`) it has two landlord-homepage commits (`ca2f47d`, `9ae500a`).
- Those commits left 3 unit tests failing on `main`. They're fixed here, see D4.

## How things were tested
| Level | Used for |
|---|---|
| Real database integration | Local Postgres 16 with every repo migration, plus real Supabase Auth (GoTrue v2.164) and PostgREST v12. Users sign up, log in and query through the API with their own JWTs, so RLS is enforced. |
| Real Edge Function code | `create-payment-intent` and `stripe-webhook` run **unmodified** under Deno 2.9. Only `api.stripe.com` is faked; Idempotency-Key is honoured as Stripe does. |
| Authenticated browser E2E | The real app (Vite) in Chromium at 320, 390 and 1280px, with separate browser contexts per user. Stripe.js is stubbed because it's offline. |
| Unit tests | `npm test`: 1128/1128 (baseline 1113/1116). |
| Not used | Stripe **test mode** (no keys or network), WebKit/Safari (not installed), live AI model, Supabase Storage. |

Reconstructed production rules are marked in `tests/db/tenant_auth_layer.sql`. They cover tenant claim, tenant and maintenance policies, and `tenant_payment_methods`.
Everything else comes verbatim from repo migrations.

## Defect register
| ID | Sev | Status | What | Who | Fix / test | Deploy |
|---|---|---|---|---|---|---|
| D1 | **P0** | **FIXED** | **Co-tenants could pay more than the lease owes.** `create-payment-intent` read the payable amount *before* taking the lease's payment slot. If a co-tenant's payment completed in between, both passed: $1,000 + $1,000 accepted against $1,500. Reproduced with the real function. | Every shared lease (Unit 12 today) | Re-read `a2_pay_rent_internal` after acquiring a new slot; refuse and release the slot if the amount no longer fits. `tests/db/payment-concurrency.e2e.mjs`: 6/7 before, 7/7 after, on both schemas. | Edge Function |
| D2 | P1 | **FIXED** | **Home shows "Balance unavailable" to every tenant who owes rent or is paid up.** The card compared `balancePresentation().cents`, a field that object doesn't have. Only a processing payment rendered. Reproduced in the browser (both co-tenants). Present since the oldest commit in this clone. | All tenants (Jaida/Alisia only look right while a payment is processing) | `rentCardState()` reads `balance.cents`. `tests/home-rent-card.test.mjs`; browser re-run shows $1,500.00. | Vercel |
| D3 | P1 | **FIXED (staged)** | **Co-tenants can't see each other's maintenance requests**, management's replies or photos, and can't add to them. Every tenant policy gates on "my own tenant record filed it". | All shared leases | `STAGED_20261208000000_lease_households.sql` + rollback. Current members of a current lease can read requests, tenant-visible comments and photos, and comment. Filing, editing, internal notes, vendor credentials, other units and former tenancies are unchanged. Client falls back to own-only if the function is absent. `tests/db/shared-maintenance.e2e.mjs`: 12/12 with, 7/12 without; rollback byte-identical; browser verified. | Migration (approval) + Vercel |
| D4 | P2 | **FIXED** | Portfolio Overview "Rent collection" counted late fees and utilities as rent collected. The redesign also left 3 unit tests red on `main`: two stale source assertions, one font-weight rule. | Landlord | Counts Rent (and uncategorised legacy) only; tests updated to the new structure. | Vercel |
| D5 | P1 | OPEN (ops) | **No UI creates leases or adds a co-tenant to one.** A tenant added after the 12-01 backfill is not a lease member: $0 rent shown, payments tenant-level, no shared maintenance. Rent added per tenant from the landlord screen has no `lease_id`: double billing ($3,000) or $0 for the other co-tenant (verified earlier on the real engine). | Every new or changed household | Workaround: checklist §4 queries + manual `lease_tenants` / `recurring_charges.lease_id` by a developer. Product fix (lease membership UI) is P3 scope. | — |
| D6 | P1 | OPEN (approval) | Without `STAGED_20261203000000_co_tenant_ledger_receipts` the non-paying co-tenant's Home and Activity keep showing $1,500 after the lease is paid. Re-verified tonight through the real webhook. | Shared leases | Already packaged in `overnight-handoff/RELEASE_APPROVAL.md`. Production state unknown. | Migration |
| D7 | P1 | OPEN | **Lease documents are per tenant.** A lease PDF uploaded to Jaida is not visible to Alisia (storage policy and screen are per tenant record). No shared, property-wide, addendum or insurance documents exist. | Shared leases | Workaround: upload the lease to each co-tenant. Shared documents = feature work (P3). | — |
| D8 | P2 | OPEN (latent) | **A tenant on two leases (renewal) breaks payments.** `create-payment-intent` uses `lease_tenants…maybeSingle()`, which errors with 2 rows → "Could not verify lease membership". `a2_pay_rent_internal` picks a lease with `LIMIT 1` and no ordering. Unreachable today: nothing creates a second lease. | Future renewals | Before any renewal: end the old membership, or filter to the current lease (small change, not made tonight). | — |
| D9 | P2 | OPEN | Two tenants with one email: only one can ever log in, and the other's onboarding shows the "email doesn't match" message. | Couples sharing email | Checklist §4: one email per person. | — |
| D10 | P2 | OPEN | Home says "Next due Jan 1" while December rent is still owed. | Tenants | Copy fix later. | — |
| D11 | P2 | OPEN | Portfolio Overview builds "scheduled" rent from `units.rent_amount` and buckets payments by the browser-local payment month. It can differ from Financials (ledger) near month ends, or when contract rent differs from unit rent. | Landlord | Known homepage limitation; use Financials as the source of truth. | — |

### Security and authorization findings (not defects in the code paths tested)
- **No landlord isolation.** Every landlord policy is `is_landlord()` (role only). A second landlord account that owns no property read all 12 tenants, every maintenance request, every lease and each tenant's ledger (verified via the API).
  Fine for one owner. **Don't create a second management account** (e.g. for a hired PM) unless they should see everything, including Financials and Stripe settings.
- **Payment-method trust depends on an unseen policy.** `create-payment-intent` accepts a bank account if a `tenant_payment_methods` row (tenant, customer, method) exists and Stripe confirms method↔customer.
  The browser writes that table directly. If production RLS ever lets a tenant read or write another tenant's row, a co-tenant could pay with a lease-mate's account.
  - Verify with checklist §3.
  - Recommended hardening (not done, it adds a Stripe call): also require the Stripe customer's `metadata.tenant_id` (set by `create-setup-intent`) to equal the caller's tenant.
- **Verified with real JWTs:**
  - a tenant can't read or modify another unit's tenant row, balance, ledger, maintenance or comments;
  - a tenant can't pay as another tenant, or with a co-tenant's or removed bank account;
  - a tenant can't comment as someone else or as management, read internal notes or read vendor PINs;
  - former tenants don't see the next tenancy, and new tenants don't see the former tenancy;
  - a landlord can't be linked to a tenant record.
- **Messages:** each co-tenant has a private thread with management. A shared household conversation is **NOT IMPLEMENTED**. That's the safe default, so I didn't widen anything.
  The production SELECT policy for `messages` isn't in the repo (checklist §3).

## Payment verification summary
- **Shared lease accounting: PASS** (real DB + real webhook).
  - Both co-tenants see $1,500 payable, then $0 payable / $1,500 processing, then $0 after settlement.
  - The landlord sees one collected payment, not one per tenant.
  - A 3-tenant lease has one $1,800 obligation.
- **Lifecycle: PASS.**
  - processing → failed: payable goes back to $1,500 for both.
  - The second co-tenant pays → succeeded: 5% fee ($75), routed to the owner.
  - Duplicate deliveries are harmless, and a late failure after success is ignored.
  - An event that arrives before the row exists returns 500, so Stripe retries.
  - Bad, stale and wrong-secret signatures and wrong-scope events are rejected.
- **Bank account authorization: PASS.** A co-tenant's account, a removed account, the wrong customer and another tenant's id all get 403, with no Stripe charge. This depends on the production RLS check above.
- **Partial payments: PASS.** $400, then $700 (refused: over the remaining $600), then $600 from a second account. Fees $20 and $30.
- **Amount validation: PASS.** 0, negative, 1234.5, "12abc", over-balance and missing purpose are all refused before Stripe.
- **Duplicate and concurrency:**
  - Double-click: one PaymentIntent and one row.
  - Three co-tenants at once: exactly one accepted.
  - Stale-balance race: **FAIL → FIXED** (D1).
- **"One ACH processing per lease" is not enforced server-side.** Several partial payments can be processing at once. Their total is bounded by the amount owed (safe after D1). Documented, not changed.
- **Stripe test mode: BLOCKED** (no keys or network). The fake Stripe mirrors the fields the code reads.
- **Jaida's payment: BLOCKED** (no production access). See checklist §1.
- **Automatic settlement in production: not verified.** The handler path is verified locally end to end.

## Shared-lease functionality matrix
See `REGRESSION_TEST_MATRIX.md` for every test ID.

| Functionality | Single | Two co-tenants | Three co-tenants | Private data protected | Status |
|---|---|---|---|---|---|
| Authentication (invite, claim, password, login, concurrent sessions, account switch) | PASS | PASS (API + browser) | PASS (API, concurrent) | PASS | PASS |
| Lease visibility (unit/property on Home) | PASS | PASS | PASS | PASS | PASS |
| Shared rent balance | PASS | PASS* | PASS* | PASS | *needs D6 migration; Home fixed by D2 |
| Payment processing status | PASS | PASS | PASS | PASS | PASS |
| Individual bank accounts | PASS | PASS | n/t | PASS† | †depends on prod RLS check |
| Payment history | PASS | PASS ("Paid by …" with D6) | n/t | PASS | PASS with D6 |
| Shared maintenance requests | PASS | FIXED (staged) | FIXED (staged) | PASS | needs migration approval |
| Maintenance comments | PASS | FIXED (staged) | FIXED (staged) | PASS (internal notes hidden) | needs migration approval |
| Shared communications | — | NOT IMPLEMENTED | NOT IMPLEMENTED | PASS (private threads) | limitation |
| Private communications | PASS (code) | prod policy unverified | — | unverified | BLOCKED (§3 check) |
| Shared lease documents | PASS | FAIL (per-tenant only) | FAIL | PASS | D7 workaround |
| Private documents | NOT IMPLEMENTED | — | — | — | — |
| AI assistant context | unit-tested | unit-tested (lease-aware payment context) | — | owner check verified in code | live model BLOCKED |
| Lease membership changes | — | NOT IMPLEMENTED (no UI) | NOT IMPLEMENTED | PASS (former/new tenancy isolation) | D5 |

## Automated test summary
| | Baseline | Final |
|---|---|---|
| `npm test` | 1116 tests, **3 fail** | 1128, **0 fail** |
| `npm run test:db` | 13/13 | 13/13 |
| `npm run build` | OK, 7/12 functions | OK, 7/12 functions |
| New real-stack suites | — | `cotenant-signup` 16, `shared-maintenance` 12, `payment-concurrency` 7, `payment-lifecycle` 7 (all pass with staged migrations) |
| Browser | — | Co-tenant onboarding ×2 viewports, shared maintenance, a 3-viewport sweep of every tenant route + same-browser account switch, every landlord route (Chromium): **60/60 pages clean** (no page errors, no horizontal overflow at 320px, no stuck loaders, no data from the previous user after the account switch) |

## Not tested or blocked
- **BLOCKED:**
  - production read-only checks, Jaida, backups, deployed versions (no access);
  - Stripe test mode;
  - WebKit/mobile Safari;
  - live AI responses;
  - Supabase Storage (document and photo upload/download policies; reviewed in SQL only).
- **NOT TESTED** (time):
  - 100/1,000-unit synthetic portfolios;
  - password reset and session expiry;
  - document and photo upload flows;
  - notification delivery (by design: nothing was sent);
  - network-failure injection beyond the Stripe-unreadable and event-before-row paths.
- Static review only: landlord Financials and Reports reconciliation beyond the API figures above.

## Shortest path to onboarding
1. Approve and deploy this PR's Edge Function + app.
2. Apply the approved migrations:
   - `STAGED_20261203000100` and `STAGED_20261203000000`, if not already in production;
   - `STAGED_20261208000000_lease_households`.
3. Run the read-only checks in `ROLLOUT_CHECKLIST.md` §1, §3 and §4; fix lease membership and rent schedules from §4.
4. Upload each lease to every co-tenant.
5. Invite one household, watch it finish, then the rest.
