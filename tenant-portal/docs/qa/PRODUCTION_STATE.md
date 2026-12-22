# Modus production state (as of 2026-12-22)

This replaces the deploy sequence in `RELEASE_MANIFEST.md`, which described PR #14 on 2026-12-07. PR #14 and PRs #16–#63
have since been merged and deployed. This page records what is live and how to confirm it.

## How to tell what production has
- **File names don't tell you.** Files keep their `STAGED_` prefix after they are applied. For example, `STAGED_20261219230000_prepaid_last_month_rent` was applied on 2026-12-19 and still has the prefix.
- **Run `PRODUCTION_STATE_CHECK.sql`** (read-only, one SELECT) in the Supabase SQL editor. It lists every `STAGED_` migration with `applied` true or false:
  - **true:** the migration is in production.
  - **false or empty:** it isn't, or a prerequisite is missing.
- **How each row is detected:** it looks for something only that migration leaves behind, such as a function, a column, a grant, or a line in a function body.
- **Tested:**
  - On a local database: the first three markers read false before their migrations and true after.
  - For the rest: each marker string was checked against the text its migration writes.

## What is live (reported by the working sessions of 2026-12-18 to 12-22; confirm with the check above)
| Area | State | Source |
|---|---|---|
| App (Vercel) | `main` at #63 (`b40cd8c`) | merged PRs; the live login page checked after deploy |
| Pay Rent | On from Dec 22; rent payable up to 10 days early; one payment covers rent, late fees and other charges | PRs #41, #51, #52 |
| Late fees | Added automatically from the 6th; an exemption covers only its tenant and lease; no automatic Eviction Watch | PRs #49, late-fee fixes |
| Rent reminder | One text on the 5th to tenants who still owe; the old rent-reminder Edge Function deleted 2026-12-22 (backup kept by the owner) | PR #53, session 2026-12-22 |
| Owner texts | Tickets, messages and replies, with rate limits; at most 3 new-ticket texts per unit per hour; emergencies are never held back | PRs #48, #59 |
| Saved banks | Tenants can only remove a bank or set a default; only the server adds banks | PR #59 (applied 2026-12-21) |
| Last month's rent held ahead | Account 2150 | applied 2026-12-19 |
| `reconcile-payment` | Redeployed 2026-12-22 with the current shared Stripe code | PR #63 |
| Tenants | 17 current tenants, all on a lease, 0 open charges on 2026-12-21; everyone paid through December | session 2026-12-21 |
| Never applied, by design | `STAGED_20261201100000_messages_record_integrity` | not part of any release |

## Open items
- **Owner, by Jan 4:** record rent paid outside Modus (cash, check, Zelle), so no one is charged a late fee by mistake.
- **Unit 1:** must finish account setup before paying online.
- **Not built:** confirming tenants' phone numbers with a code. Check first that the Twilio (A2P) approval covers it; planned after January rent.

## Watch dates (message the working session on each)
| Date | What should happen | What to check |
|---|---|---|
| First January online payment | Pay Rent charge | One `payments` row; Stripe and Modus agree; no duplicate |
| Jan 1 | January Rent charge on every lease | One Rent charge per lease, at the contract amount |
| Jan 5 | Reminder text to tenants who still owe | One text each; none to paid-up tenants |
| Jan 6 | First automatic late fees | Only unpaid, non-exempt leases; one fee each |
| ACH settlement (about 3–5 business days after each payment) | Webhook marks the payment paid | Status `paid` and Money page matches Stripe payouts |
