# Modus PM: final production readiness and tenant rollout (2026-12-07)

> **Release manifest:** `RELEASE_MANIFEST.md`, which gives the deploy sequence, stage compatibility, verification and rollback, takes precedence over §G where they differ.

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
| Unit tests: `npm test` | 1128/1128 | **1148/1148** (incl. 10 new household-notification tests) |
| DB tests: `npm run test:db` | 13/13 | **13/13** |
| Build | OK | **OK**; Vercel functions unchanged (7/12) |
| Real stack: `lease-households` (28 tests) | without the migration: 1/28 | **28/28** (incl. AI privacy and real-schema notification queries) |
| Real stack: `shared-maintenance` | 12/12 | **12/12** |
| Real stack: `payment-concurrency` | 7/7 | **7/7** |
| Real stack: `payment-lifecycle` | 7/7 (intermittent race) | **7/7**, race fixed and unit-tested |
| Real stack: `cotenant-signup` | 16/16 | **16/16** |
| Browser: `household-browser` (Chromium, 320/390/1280) | — | **63/63** (incl. assistant vs management audience) |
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
- **No notification preferences.**
  - The Account screen's "Email notifications" and "SMS notifications" switches were display-only: nothing saved them and no code read them. They are now **hidden**; no preference system was built.
  - Every tenant-facing email goes to every applicable member. That's also how maintenance emails behaved before.
- **Emails go only to members with a portal account.** Tenants who were invited but haven't signed up are skipped, because they have nothing to open yet.
- **Co-tenants are not emailed about each other's replies.**
  - Management is emailed about every tenant reply on a ticket.
  - Other household members see those replies in the portal.
- **Notification emails are triggered by the landlord's browser** right after a message or update is saved.
  - If that request never reaches the server, the update is still saved and visible in the portal, but no email goes out.
  - There is no sweep for missed tenant emails. Maintenance has one only for alerts to management.
- **The AI assistant can file a maintenance request** when a tenant describes a repair. That request is shared with the household, as all requests are; the private chat itself is not. The assistant tells the tenant it filed one.
- **Unpaid charges on a lease after renewal can't be paid in the portal** (existing limitation; the payment architecture is unchanged). See "Release update" §3 below.
- **The first tenant message in a household** that has never talked to management is addressed to the production landlord account (as today). Single-owner only.
- **No landlord isolation:** any landlord account sees everything. Don't create a second management account.
- **The landlord sign-in screen admits a fixed list of emails.**
- **WebKit / Safari:** layout verified in Chromium mobile emulation only.

## Release update: notifications and AI conversation privacy

**1. Tenant notifications (implemented).** Existing email infrastructure only: Resend through `api/notify`, with escaped server-side templates and per-payload idempotency keys. No SMS, push or new platform.
- **Management message → every household member.**
  - The landlord inbox, and broadcast, raise `management_message { message_id }` after saving.
  - The server checks that the caller is management and sent this message.
  - Recipients are every non-archived member of the message's lease who has a portal account and a valid email (`api/_lib/householdRecipients.js`).
  - Each person gets one email: the message text and a link to `/messages`.
- **Maintenance updates → every household member.**
  - Status changes (`ticket_status`) and management comments (`landlord_comment`) go to every member of the ticket's lease, not only the filer.
  - Each email links to `/maintenance/<id>`.
  - Internal notes are never emailed.
  - SMS behaviour is unchanged: still the filer only, for status changes and replies.
- **A co-tenant's reply on a shared ticket now alerts management.** Before, `tenant_comment` refused anyone but the filer, so the request returned 403.
- **No duplicates:**
  - One email per person per event. The idempotency key is `<event>:<record id>:<tenant id>`, plus a hash of the payload.
  - Two records sharing an address get one email.
  - Broadcast now writes one message per household instead of one per tenant. Otherwise a 3-person household would have received 3 copies in the shared conversation and 9 emails.
- **Before the lease migration** the recipients fall back to exactly today's behaviour: the filer, or the tenant the message is filed under.

**2. AI conversation privacy (fixed).** I checked first, and the earlier draft of this PR did **not** separate the two: the lease migration stamped every message with the lease, so a tenant's questions to the assistant, and its answers, would have been visible to co-tenants. Now:
- **Management → tenant messages** are always on the lease, shared with the household.
- **Tenant → management** messages are shared only when the tenant sends them to management.
  - The screen has a two-way choice: "Ask the assistant · not shared with your household" and "Message management · shared with …". "Talk to a person" always goes to management.
  - The client asks for sharing by sending its lease id. The database replaces it with the tenant's own current lease, so nobody can post into another lease.
- **Assistant chats stay private:** a tenant's questions to the assistant, and its answers, have no lease. Only that tenant and management can read them, as before.
  - The tenant sees "Not shared with your household" on those messages, and the screen says management can still see them. (The earlier label, "Private to you", was inaccurate because management can read them.)
  - The landlord sees "Not shared with the household · <name> only".
- **The AI's reply follows the message it answers** (`classify-and-route`, the fail-safe reply and the unanswered-message sweep): a private question gets a private answer; a message to management gets a shared one.
- **What the AI can read:**
  - conversation history from the asking tenant's own record only, so never a co-tenant's private chat;
  - shared lease information through the existing lease-aware payment context and approved knowledge.

  Unchanged, and verified by test.
- Tests:
  - On the real stack: Ava's private question and the AI's answer are invisible to Ben and Cal, visible to management, and leave Ben's unread count unchanged.
  - A service-role row can't be pushed into another lease.
  - In the browser: the private question is stored without a lease and Ben doesn't see it.

**3. Outstanding balance on a lease after renewal: known limitation (documented only; nothing changed).**
- **Behaviour:**
  - Renewing ends the old lease the day before the new one starts.
  - From then on, Pay Rent and the Home balance price only the applicable (new) lease.
  - A charge still unpaid on the old lease stays on the old lease's ledger. It remains correct and visible to management in Financials, but tenants can't pay it through the portal.
- **Operating guidance until it is resolved:**
  - Before renewing a lease, check its balance in Financials and collect anything outstanding first.
  - If a balance remains after renewal, management follows up with the household outside the portal and records any payment received through the existing manual-payment process.
  - Don't void legitimate charges and re-enter them on the new lease to make them payable. That rewrites the financial history of a real obligation and is not an approved workflow.
- **Resolution deferred** to a separate, reviewed change, outside this release. One direction to evaluate there: let Pay Rent include unpaid charges on earlier leases the household belongs to, allocated oldest first. That touches `a2_pay_rent_internal`, the payment lock and receipt allocation, which is a payment-architecture change.
- **Before invites:** confirm no Clifton Manor lease is due to renew with a balance outstanding (checklist §7).

## G. Ordered actions for you

1. **Don't touch Unit 12's payment.** When Stripe shows Succeeded, run checklist §1.
2. **Review PR #14** and approve the merge (I won't merge it).
3. **Deploy:**
   - `supabase functions deploy create-payment-intent`;
   - `supabase functions deploy stripe-webhook`;
   - `supabase functions deploy reconcile-payment` (it shares the changed `_shared/stripe-events.js`);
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
8. **Conversation:** tell each household that messages to management are shared with everyone on the lease (and emailed to each member), and that questions to the assistant are not shared with the household but management can see them.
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
