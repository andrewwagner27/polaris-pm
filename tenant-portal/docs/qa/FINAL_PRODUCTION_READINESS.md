# Modus PM: final production readiness and tenant rollout (2026-12-07)

Supersedes the verdict in `OVERNIGHT_PRODUCTION_READINESS.md`; that file's defect register (D1–D11) still applies, with the status updates in §D below.
Personal information: tenants are referred to by unit. No production data was read; every test used synthetic people (`tests/db/cotenant_fixture.sql`).

## A. Verdict: CONDITIONAL GO

**Can the remaining Clifton Manor tenants be onboarded safely once Jaida's payment settles and the approved changes are deployed?**
**Yes, with conditions.** The conditions are deploy and verify steps. No code work is outstanding.
1. Unit 12's payment shows **Succeeded** in Stripe and **paid** in Modus with no manual edit (checklist §1).
2. This PR is deployed in the order in §G:
   - Edge Functions `create-payment-intent` and `stripe-webhook`;
   - the app;
   - `STAGED_20261203000100` and `STAGED_20261203000000`, if not already applied;
   - then `STAGED_20261208000000_lease_households`.
3. The read-only policy checks pass (checklist §3). Above all, saved bank accounts must be readable only by their owner.
4. Each household is set up in the new **Lease** panel before it is invited (checklist §4):
   - every co-tenant on the lease;
   - one Rent schedule;
   - an email for each person;
   - opening balance entered;
   - the lease document uploaded once.

Until 1–3 are done: **NO-GO for inviting more households.**

**Production state: not verified.** This environment cannot reach `getmodusam.com`, the Supabase project or Stripe, and holds no production credentials. I did not ask for live secret keys to be placed in a cloud container. Every production question in this report is answered by a read-only query or a dashboard step in `ROLLOUT_CHECKLIST.md`.

## B. Jaida's $1,500 ACH (Unit 12): BLOCKED (no production access)

| Question | Status | How to answer it (read-only) |
|---|---|---|
| Stripe status | BLOCKED | Stripe Dashboard → Payments → the Unit 12 PaymentIntent. Expect Succeeded, $1,500.00, fee $75.00, owner's `acct_…`. |
| Modus status | BLOCKED | Checklist §1 query. Expect exactly one `payments` row, `status='paid'`, `lease_id` = Unit 12's lease. |
| Shared balance for both co-tenants | BLOCKED | Both Home screens should say "You're paid up". If the co-tenant who didn't pay still shows $1,500, `STAGED_20261203000000` is missing. Verified locally both ways. |
| Landlord Financials vs homepage | BLOCKED | Checklist §7. Locally the landlord sees one $1,500 collection, not one per tenant. |
| Webhook reconciliation | BLOCKED | Stripe → Webhooks → Recent deliveries: all 2xx. The handler is idempotent, so resend is safe. |
| Applied migrations | BLOCKED | Checklist §2 query (function fingerprints). |

**Don't touch the payment.** If it is still processing, wait. ACH takes 3–5 business days.

## C. Functional readiness matrix (synthetic households, real Auth + PostgREST + RLS)

Statuses:
- **FIXED:** broken or missing before this work; now works, with the staged migration where noted.
- **PASS:** worked and still works.
- **BLOCKED:** no access.
- **UNTESTED:** not exercised.

| # | Capability | 1 tenant (Unit 2) | 2 tenants (Unit 1) | 3 tenants (Unit 4) | Evidence |
|---|---|---|---|---|---|
| 1 | Invite → account → claim → sign in | PASS | PASS | PASS | `cotenant-signup` 16/16 (API, plus browser at 2 viewports) |
| 2 | Account switching in one browser (no leaks) | PASS | PASS | PASS | `portal-sweep` 60/60, 3 viewports |
| 3 | Password reset from the emailed link | PASS | PASS | PASS | `lease-households` (API) + `household-browser` (ForgotPassword → mail → ResetPassword → sign in). Per person, household size doesn't matter. |
| 4 | Unit and current lease shown | PASS | PASS | PASS | `my_current_lease` per tenant |
| 5 | Applicable lease after renewal / holdover | FIXED | FIXED | FIXED | D8: `lease_current_for_tenant`. Renewal payment lands on the new lease. |
| 6 | One shared rent obligation (no double billing) | PASS | PASS* | PASS* | *needs `STAGED_20261203000000`. A second Rent schedule on a lease is refused (FIXED). |
| 7 | Pay with own bank account | PASS | PASS | PASS | Real `create-payment-intent` under Deno with fake Stripe |
| 8 | Duplicate and overpayment prevention | PASS | FIXED | FIXED | D1 P0; `payment-concurrency` 7/7 |
| 9 | Settlement, failure, retry, webhook races | PASS | FIXED | FIXED | New: a late failure could overwrite a success under concurrent delivery; fixed. `payment-lifecycle` 7/7. |
| 10 | Bank account ownership | PASS† | PASS† | PASS† | †also depends on the production RLS check (§3) |
| 11 | Payment history and attribution | PASS | PASS* | PASS* | *with `STAGED_20261203000000` |
| 12 | Shared maintenance (file, see, reply, comment, resolve; internal notes private) | PASS | FIXED | FIXED | `shared-maintenance` 12/12 |
| 13 | One lease conversation (attribution, order, history, new household isolated) | PASS | FIXED | FIXED | `lease-households` + browser: one landlord thread "Ava, Ben and Cal" |
| 14 | Per-person unread | PASS | FIXED | FIXED | Ben reading leaves Ava and Cal unread |
| 15 | Shared lease documents (upload once; open and download; property / lease / personal audiences) | FIXED | FIXED | FIXED | Real upload → download in the browser through RLS-enforcing storage stand-in |
| 16 | Lease management in the landlord UI (create, add existing, invite, remove, dates, renew, end) | FIXED | FIXED | FIXED | Browser: rent unchanged when a co-tenant is added; removal keeps history; one schedule after renewal |
| 17 | AI assistant: lease context, disclaimer, Terms / Privacy, no commitments | PASS (unit) | PASS (unit) | PASS (unit) | `ai-safety` and payment-context unit tests; replies join the household conversation (e2e). Live model: BLOCKED. |
| — | Stripe test mode | BLOCKED | BLOCKED | BLOCKED | No keys or network |
| — | WebKit / Safari | BLOCKED | BLOCKED | BLOCKED | Not installed here |
| — | Production (Unit 12, migrations, policies) | BLOCKED | BLOCKED | BLOCKED | §B |

## D. Changes in PR #14 (since the overnight report)

**Database: `STAGED_20261208000000_lease_households.sql`.** One migration with preconditions, and a rollback alongside it.
- **Applicable lease** (`lease_current_for_tenant`): the newest lease that has started; otherwise the earliest upcoming one; a holdover continues until a newer lease starts.
  - `a2_pay_rent_internal` now uses it. This fixes D8: a renewal broke payments.
- **Household membership:** the non-archived people whose current lease is the same lease.
- **Shared maintenance:** as before.
- **Lease conversation:**
  - `messages.lease_id` is stamped by trigger from the sender's tenant record; the client can't choose it.
  - Members read their lease's messages, current and earlier leases they still belong to.
  - Per-person read marks (`message_reads`).
  - Pre-migration messages keep `lease_id` NULL, so they stay private.
- **Shared documents:** table `shared_documents` with property, lease and personal audiences. Files are readable only through a visible document row.
  - Lease documents follow the same "still a member" rule as the conversation, so a renewal keeps the original visible.
- **Lease actions** (landlord-only, SECURITY DEFINER, all validated): create, add, remove, set dates, end, renew.
  - Adding a person never adds rent.
  - Removing the person a schedule is attached to moves the schedule to a remaining member.
  - The last member can't be removed.
  - Ending a lease voids only not-yet-due schedule rent.
  - Renewal ends the old lease the day before, copies the members and starts one new Rent schedule.
- **One Rent schedule per lease**, enforced by trigger, from any screen.

**Edge Functions:**
- `create-payment-intent`:
  - P0 overpayment fix;
  - uses the applicable lease;
  - falls back to the old lookup if the migration isn't applied;
  - returns 503 on lookup errors.
- `stripe-webhook` (via `_shared/stripe-events.js`, also used by `api/stripe-webhook.js` on Vercel): failure updates are conditional, so a concurrent success is never overwritten.

**App:**
- Tenant Messages:
  - household conversation, with a note naming who shares it;
  - "{name} · your household" labels;
  - per-person unread.
- Home and the nav badge use the same unread count. Also a fix for an import that was shadowed on Home.
- Landlord Messages:
  - one thread per household;
  - "Household of N" and pending invites;
  - a "Private (earlier)" tag on pre-migration messages.
- Tenant Documents:
  - shared documents, showing who can see each one;
  - Open and Download.
- Landlord tenant → **Lease** tab: the new Lease panel. The legacy per-tenant lease dates are hidden once the panel is active.
- Landlord screens: `fetchLeaseContext` requested `leases.status`, which the documented schema doesn't have.
  - The query failed (400), so contractual co-tenant grouping was silently lost. Fixed.
- Every new screen and helper falls back to the old behaviour when the migration isn't applied.

**Test infrastructure (not shipped):**
- `household-browser.mjs` (55 checks);
- a storage stand-in in the gateway that runs object operations as the signed-in user;
- an SMTP sink.

**Correction to the overnight report:** the overnight landlord browser sweep never actually signed in.
- The harness waited on a URL pattern that matched the login page itself.
- It used an email the landlord login screen doesn't admit.

Its "14 landlord routes clean" result was not valid. The harness is fixed, and the landlord routes now pass after a real sign-in.

**Defect status:**
- D5 (no lease UI): FIXED.
- D7 (per-tenant documents): FIXED.
- D8 (renewal breaks payments): FIXED.
- D6: still needs `STAGED_20261203000000`.
- D9 (shared email), D10 (copy), D11 (Overview vs Financials near month end): open.
- New, fixed:
  - webhook failure/success race;
  - `fetchLeaseContext` schema mismatch;
  - documents hidden after renewal;
  - first message from a co-tenant whose own thread was empty.

## E. Testing (actually executed; inspection is labelled as such)

| Level | Baseline (start of this phase) | Final |
|---|---|---|
| Unit tests: `npm test` | 1128/1128 | **1138/1138** |
| DB tests: `npm run test:db` | 13/13 | **13/13** |
| Build | OK | **OK**; Vercel functions unchanged (7/12) |
| Real stack: `lease-households` (24 tests) | without the migration: 1/24 | **24/24** |
| Real stack: `shared-maintenance` | 12/12 | **12/12** |
| Real stack: `payment-concurrency` | 7/7 | **7/7** |
| Real stack: `payment-lifecycle` | 7/7 (intermittent race) | **7/7**, race fixed and unit-tested |
| Real stack: `cotenant-signup` | 16/16 | **16/16** |
| Browser: `household-browser` (Chromium, 320/390/1280) | — | **55/55** |
| Browser: `portal-sweep` (Chromium, 3 viewports, tenant + landlord) | 60/60, landlord half invalid | **60/60**, landlord signed in |
| Stripe test mode, WebKit, production, live AI | BLOCKED | BLOCKED |

**Real stack:** Postgres 16 with every repo migration, plus real GoTrue and PostgREST.
- Requests use each person's own JWT, so RLS is enforced.
- Edge Functions run unmodified under Deno.
- Only Stripe and Supabase Storage are stood in.
- The storage stand-in enforces the same `storage.objects` policies by running as the user.

Policies the repo doesn't contain (production `messages` SELECT/UPDATE, `tenant_payment_methods`) are reconstructed in `tests/db/tenant_auth_layer.sql` and must be confirmed in production (§3).

## F. Blockers and limitations

**Production access (BLOCKED):**
- Unit 12's payment, applied migrations, live policies, backups, deployed versions;
- Stripe test mode.

**Approval-gated:** merge, deploy, the three migrations.

**Operational, before invites:**
- lease membership and one Rent schedule per lease;
- opening balances;
- one email per person;
- lease documents uploaded once;
- the §3 policy checks.

**Product limitations, documented and not changed:**
- **No message notification emails.** The in-app unread badge is the only signal.
  - Maintenance emails go to the person who filed the request only.
  - Tell households to check the portal.
- **The household conversation is shared by design:**
  - Everything a tenant writes to management, or asks the AI, is visible to everyone on the lease.
  - The screen says so.
  - Earlier private messages stay private.
  - There is no private channel. Use phone or email for private matters.
- **Unpaid rent after a renewal:** rent still owed on the old lease is not payable through Pay Rent after the renewal starts. It stays on the old lease's record. Collect it before renewing, or enter it on the new lease.
- **The first tenant message in a household** that has never talked to management is addressed to the production landlord account (as today). Single-owner only.
- **No landlord isolation:** any landlord account sees everything. Don't create a second management account.
- **The landlord sign-in screen admits a fixed list of emails.**
- **WebKit / Safari:** layout verified in Chromium mobile emulation only.

## G. Ordered actions for you

1. **Don't touch Unit 12's payment.** When Stripe shows Succeeded, run checklist §1.
2. **Review PR #14** and approve the merge (I won't merge it).
3. **Deploy:**
   - `supabase functions deploy create-payment-intent`;
   - `supabase functions deploy stripe-webhook`;
   - merge, so Vercel deploys the app and `api/stripe-webhook.js`.
4. **Check migrations** (checklist §2). If needed, run `PREFLIGHT_STAGED_20261203.sql`, then apply:
   - `STAGED_20261203000100_acquire_payment_token_fix`;
   - `STAGED_20261203000000_co_tenant_ledger_receipts`.
5. **Apply `STAGED_20261208000000_lease_households`.** Its preconditions stop it if anything is unexpected. The rollback file is alongside it.
   - Leave `STAGED_20261201100000_messages_record_integrity` out: it's an older, unrelated staged file and is not part of this release.
6. **Smoke test** as the landlord and as one tenant whose household is already set up. Don't pay.
7. **Run the policy checks** (checklist §3).
8. **Set up each household in the Lease panel and invite it, one household first.**

**Rollback order:** the reverse.
- `ROLLBACK_STAGED_20261208000000_lease_households.sql` stops if shared documents exist, so files aren't orphaned.
- Messages keep their `lease_id` values.
- Then the app.
- Then the functions (previous version from the Supabase dashboard).

## H. Clifton Manor rollout checklist
The full checklist with every query is `ROLLOUT_CHECKLIST.md`. In order:
1. **Unit 12's payment:** Stripe Succeeded, Modus `paid`, both co-tenants paid up, no manual edits.
2. **Reconciliation:** Landlord Financials = Stripe payouts for December; webhook deliveries all 2xx.
3. **Deploy** (§G 2–5) and **verify** (§G 6–7).
4. **Households:** run the household readiness query (checklist §4). For each unit, all of these must be true:
   - every current tenant is on exactly one current lease;
   - one Rent schedule at the contract amount;
   - an email for each person;
   - no archived tenant on a current lease.
   - Fix anything else in the Lease panel.
5. **Opening balances:** enter amounts owed or prepaid from Hemlane as charges or credits on the lease, before invites. Deposits are not rent payments.
6. **Documents:** upload each executed lease once (audience "Everyone on this lease") and property rules once ("Every household at Clifton Manor"). Keep legacy per-tenant PDFs as they are.
7. **Maintenance:** open requests from Hemlane get re-entered by management, or tenants file them after onboarding. Tell households that requests are shared within the lease.
8. **Conversation:** tell each household that messages to management are shared with everyone on the lease, and that there are no notification emails for messages.
9. **Invitations:** one household first. Watch invite → password → unit → bank → Home, then the rest. Synthetic tests sent nothing to real people.
10. **Payment monitoring, first month:** daily, Financials vs Stripe; no `pending` payment older than 7 business days; one Rent schedule per lease.
11. **Renter's insurance:** not tracked by Modus. Collect certificates by email, or upload one as a personal document per tenant.
12. **Hemlane transition:** keep Hemlane read-only until every household has paid once through Modus. Export ledgers, deposits, documents and insurance records first.

### Recommendations for historical data (not done automatically)
- **Conversations:** leave pre-migration messages private, which is the default.
  - Each tenant keeps their own history.
  - The landlord sees it in the household thread tagged "Private (earlier)".
  - Don't backfill `lease_id`: it would show one person's past private messages to their co-tenants.
- **Documents:** don't convert legacy per-tenant lease PDFs, because some may be personal.
  - For each current household, upload the executed lease once as a shared lease document.
  - Remove a legacy copy only after confirming the shared one opens for every member.
