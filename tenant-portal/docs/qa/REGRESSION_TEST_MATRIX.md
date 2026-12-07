# Regression test matrix: 2026-12-07/08

**Environment.** "Real stack" means local Postgres 16 with the repo migrations, real Supabase Auth (GoTrue v2.164) and PostgREST v12.
Users act with their own JWTs. Synthetic data only (Test Manor, `*.test.invalid`).

Setup: `tests/db/e2e-up.sh`
- `STAGED=0` gives the production-equivalent schema.
- `E2E_EXTRA=<migration>` adds a staged migration.

**Levels:**
- U: unit
- DB: real database through the API
- EF: real Edge Function under Deno with fake Stripe
- BR: browser (Chromium)
- ST: static inspection only

## Personas (fixture `tests/db/cotenant_fixture.sql`)
| Unit | Lease | People |
|---|---|---|
| 1 | $1,500 | Maya + Noah (2 co-tenants; Noah's record email is mixed-case) |
| 2 | $1,200 | Sam (single) |
| 4 | $1,800 | Ava + Ben + Cal (3 co-tenants) |
| 5 | $1,400 | Dee + Eli sharing one email |
| 6 | $1,000 | Fay on the lease; Gus added later (not a lease member) |
| 8 | $1,100 | Zed (former tenant, archived, lease ended 2026-10-31); Yan (new lease) |

There's also a second landlord account with no properties.

## Authentication and onboarding
| ID | Workflow | Level | Result |
|---|---|---|---|
| A1 | Two co-tenants: invite → accept → claim → password → fresh login | DB, BR | PASS |
| A2 | Three co-tenants sign up concurrently | DB | PASS |
| A3 | Each sees only their own tenant row and their own name | DB, BR | PASS |
| A4 | Both onboard simultaneously in separate browsers (320/390/1280) and both stay signed in | BR | PASS |
| A5 | Cross-claim of a lease-mate's record / wrong-email invite | DB | PASS (refused) |
| A6 | Re-invite of a registered user becomes a magic link (no duplicate account) | DB | PASS |
| A7 | Self sign-up "find your unit" returns only the caller's record | DB | PASS |
| A8 | Shared email: only one of the two can link | DB | PASS (documented as D9) |
| A9 | Unverified account cannot claim | DB | PASS |
| A10 | Landlord cannot be linked to a tenant record | DB | PASS |
| A11 | Sign out then sign in as the co-tenant in the same browser: no previous user's name or bank last4 on Home, Account, Wallet or Messages | BR | PASS (3 viewports) |
| A12 | Password reset, session expiry | — | NOT TESTED |

## Rent and payments
| ID | Workflow | Level | Result |
|---|---|---|---|
| P1 | Home rent card shows the verified amount owed | BR, U | FAIL → **FIXED** (D2) |
| P2 | Invalid amounts (0, negative, fractional cents, non-numeric, over balance, missing purpose) | EF | PASS: refused before Stripe |
| P3 | Pay as another tenant / with a co-tenant's bank account / a removed account / a wrong customer | EF | PASS: 403, no charge |
| P4 | Double-click (two identical concurrent requests) | EF | PASS: 1 PaymentIntent, 1 row, $60 fee on $1,200, owner destination |
| P5 | Pay again while processing | EF | PASS: 409 |
| P6 | Stale-balance race: two co-tenants each submit $1,000 against $1,500 | EF | FAIL ($2,000 accepted) → **FIXED** (D1) |
| P7 | Three co-tenants submit $1,800 simultaneously | EF | PASS: exactly 1 |
| P8 | Partial payments: $400, then $700 (refused), then $600 from a second account | EF | PASS; two processing at once (documented) |
| P9 | Before / processing / failed / succeeded figures for both co-tenants and the landlord | EF, DB | PASS with staged migrations; without the co-tenant ledger migration the non-payer still shows $1,500 (D6) |
| P10 | Webhook: bad, stale and wrong-secret signatures; duplicate; out-of-order; event before row; wrong scope | EF | PASS |
| P11 | Pending payment older than 14 days still blocks double payment | ST (migration 20261204) | PASS (inspection) |
| P12 | Stripe test-mode end to end | — | BLOCKED |
| P13 | Jaida's production payment | — | BLOCKED |
| P14 | Renewal (tenant on two leases) | EF, DB | **FIXED**: payable prices the new lease; the payment lands on it (`lease-households`) |

## Shared maintenance (`tests/db/shared-maintenance.e2e.mjs`)
| ID | Workflow | Without migration | With `STAGED_20261208000000_lease_households` |
|---|---|---|---|
| M1 | A files; B and C see it; landlord sees exactly one | FAIL | PASS (DB + BR) |
| M2 | Attribution stays with the filer | FAIL | PASS |
| M3 | Landlord reply reaches every member; the internal note reaches none | FAIL | PASS (DB + BR) |
| M4 | B adds an update; A and the landlord see one copy attributed to B | FAIL | PASS |
| M5 | B cannot post as A, as management, or an internal note | PASS | PASS |
| M6 | Status changes and resolution are seen by all members | FAIL | PASS |
| M7 | B cannot edit A's request or file in A's name | PASS | PASS |
| M8 | Vendor PIN / token unreadable by tenants | PASS | PASS |
| M9 | Other units cannot read or comment, even with the id | PASS | PASS |
| M10 | Former tenant and new tenant isolated both ways; the former tenant keeps their own history | PASS | PASS |
| M11 | Co-tenant not on the lease (Gus) is not shared with | PASS | PASS (documented) |
| M12 | Rollback restores the exact prior function; re-apply works | — | PASS |
| M13 | Photo upload and read for lease-mates (storage policy) | — | ST only (uses the same function) |

## Isolation and authorization
| ID | Check | Level | Result |
|---|---|---|---|
| S1 | Tenant reads another unit's tenant rows, pay-rent data, ledger | DB | PASS (none) |
| S2 | Second landlord account sees other portfolios | DB | **Sees everything** (no landlord isolation; documented) |
| S3 | `tenant_payment_methods`, `messages` production policies | — | BLOCKED (checklist §3) |
| S4 | AI endpoint checks tenant ownership server-side | ST + 134 U | PASS |

## Browser sweep (`tests/db/e2e/portal-sweep.mjs`, Chromium)
Pages: `/home /pay /activity /wallet /maintenance /maintenance/new /messages /documents /bulletin /account` at 320, 390 and 1280px, then every landlord route at 1280px (key ones at 390px).
For each page it checks for page errors, horizontal overflow, a blank page or stuck loader, and data leaking after an account switch.
**Result: 60/60 PASS** (30 tenant pages + 12 post-switch checks across 3 viewports, 14 landlord routes at 1280 + 4 at 390).
**Correction (final phase):** the overnight run's landlord half never signed in (a URL wait that matched the login page, and an email the login screen doesn't admit). It was re-run with the landlord really signed in: 60/60. Both co-tenants' Home: "You're paid up" after the settled payment. Output in `test-results/e2e/sweep-chromium.txt` (not committed). WebKit: BLOCKED (not installed).

## Unit and suite totals
| Suite | Baseline | Final |
|---|---|---|
| `npm test` | 1113/1116 | 1128/1128 |
| `npm run test:db` | 13/13 | 13/13 |
| Real-stack e2e (new) | — | 16 + 12 + 7 + 7, all pass with staged migrations |
| `npm run build` | OK, 7/12 functions | OK, 7/12 functions |

## Lease households (`tests/db/lease-households.e2e.mjs`, 28 tests; 1/28 without the migration, 28/28 with it)
| ID | Workflow | Result |
|---|---|---|
| H1 | Each tenant resolves to their own current lease (1, 2, 3 tenants; former vs new household) | PASS |
| H2 | Household members: first names only, own household only | PASS |
| H3 | One management message → every member sees it, once; replies in order with the real sender | PASS |
| H4 | Unread is per person | PASS |
| H5 | Lease can't be spoofed; can't send as someone else | PASS |
| H6 | Pre-migration private messages not exposed to co-tenants | PASS |
| H7 | Former and new household isolated both ways | PASS |
| H8 | AI replies join the asker's household conversation | PASS |
| H9 | Lease document uploaded once, readable (row + file) by members only | PASS |
| H10 | Tenants can't create or delete shared documents | PASS |
| H11 | Property-wide and personal audiences | PASS |
| H12 | Legacy per-tenant lease PDFs unchanged | PASS |
| H13 | Tenants can't call lease actions | PASS |
| H14 | Add a co-tenant: rent stays one $1,000 obligation; a second Rent schedule is refused | PASS |
| H15 | Remove a co-tenant: future conversation hidden, history kept; the last member can't be removed; the schedule moves | PASS |
| H16 | Renewal: payable prices the new lease once; the payment and its lock are on the new lease | PASS |
| H17 | Renewal keeps household conversation and documents; new messages go to the renewed lease | PASS |
| H18 | End lease voids only not-yet-due rent; overlapping lease refused; new household lease | PASS |
| H19 | Password reset from the emailed link; old password refused; unknown email gets the same answer | PASS |
| H20 | Private question to the assistant + its answer: invisible to co-tenants, visible to management, unread unaffected for others | PASS |
| H21 | AI answer to a message sent to management is shared; a service-role row can't be pushed into another lease | PASS |
| H22 | Management message → recorded email to each of Ava, Ben, Cal (real schema, nothing sent) | PASS |
| H23 | Maintenance status update on Ben's ticket → every member, link to the request (real schema) | PASS |

## Household notifications (`tests/household-notifications.test.mjs`, 10 unit tests)
- Recipients:
  - active members with an account and a valid email;
  - archived members and not-yet-signed-up invitees skipped;
  - duplicate addresses get one email;
  - before the migration, the filer only.
- Management message:
  - one email per member, with the text and the `/messages` link;
  - repeat requests reuse the same keys;
  - a message with no lease goes to its tenant only;
  - tenants, other landlords' messages, AI messages and bad ids are refused.
- Maintenance:
  - status update and management comment go to every member, with the `/maintenance/<id>` link and per-person keys;
  - a co-tenant's reply alerts management; a stranger's is refused.

## Household browser workflows (`tests/db/e2e/household-browser.mjs`, Chromium; 63/63)
Includes the audience choice: sending to management stores it on the lease; a question to the assistant is stored without a lease, marked "Not shared with your household", and is not visible to Ben. The landlord sees it marked "Not shared with the household · Ava only".
Three-tenant conversation at 320, 390 and 1280px:
- the household note;
- management's message;
- sends stored once;
- no overflow, no page errors.

Then:
- Ben sees Ava's message with her name.
- The landlord has ONE thread "Ava, Ben and Cal" ("Household of 3"); the reply is stored once and Ben and Cal see it; Sam sees nothing.
- Lease panel: add Gus (rent unchanged); upload once; Fay and Gus open and download; another household can't see it.
- Renew at $1,100 (one live schedule; earlier lease listed); remove Gus:
  - he doesn't see the renewed lease's documents;
  - he keeps the agreement he was party to until he is archived;
  - after archiving, nothing.
- Landlord inbox and Lease panel at 390px.
- Password reset end to end in the browser.

WebKit: BLOCKED (not installed).
