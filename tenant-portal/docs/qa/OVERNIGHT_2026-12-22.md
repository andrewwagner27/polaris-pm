# Overnight rent review, 2026-12-22

Nothing was changed in production. No tenant was contacted, no payment was made, nothing was merged or deployed.
Everything below ran on a local copy of the database with made-up tenants.

## Rent: what I tested
I built a local database with **every migration in production order** (32 of 35 apply; the 3 that don't are manager
and maintenance permissions that need production-only objects, and none of them touches money). Then I ran
a simulated January (`tests/db/january-simulation.sql`):

| Scenario | Result |
|---|---|
| Morning job creates January rent (run 4 days in a row) | One Rent charge per lease, correct amounts, no duplicates |
| Pay Rent opens Dec 22 | Every household shows January rent as payable |
| One roommate pays early; payment processing | Both roommates see $0 due and "processing" |
| Rent recorded by hand (cash/Zelle), no lease on the record, including by one roommate for the household | Clears the whole household's rent; no late fee |
| Partial payment ($700 of $1,400) | Jan 5 reminder goes only to that household; Jan 6 one $50 fee for the lease |
| Late-fee job run twice on the 6th | No second fee |
| ACH still processing on the 6th | No fee while it processes; fee added once it fails |
| One payment covering the rest of rent + the late fee | Both cleared |
| Payments reaching the books | No posting errors |

**Verdict:** the January rent, reminder and late-fee rules behave correctly in every scenario I could build.

## Fixed (on branch `claude/modus-overnight-qa-wzbixh`, not live)
1. **Leasing tab error.** The page asked the database for a unit "address" column that doesn't exist (addresses are on
   properties), so the whole page failed. Reproduced locally ("column units_1.address does not exist"). Fixed, and
   checked in a browser: prospects load, the unit shows, and adding a prospect works. New test `tests/leasing-page.test.mjs`.
2. **Activity page message.** While a rent payment was processing, it said "nothing more due" even if a late fee was
   still open. It now counts late fees, like Home and Pay Rent already did.

## New safety net (staged, not applied: needs your OK)
`STAGED_20261223000000_payments_landlord_only_writes.sql`: only the landlord can add, change or delete a payment from
the browser. Today the only thing stopping a tenant from saving a fake "paid" rent record is the production access
rule on `payments`, which isn't in the repo, so I can't see it. This adds a second lock in the database.
- Tested: without it, a signed-in tenant could write a "paid" payment on the local database; with it, they can't, and
  Record payment, Pay Rent and the Stripe webhook still work (payment suites 7/7 and 7/7).
- Rollback file alongside. No app change needed.

## For you to run (read-only, Supabase SQL editor)
1. `docs/qa/JANUARY_RENT_CHECK.sql`: one January Rent charge per lease; no duplicates; no lease missing rent; no
   tenant off a lease; nothing open from earlier months; no stuck payments. **Run this first.**
2. `docs/qa/MONEY_ACCESS_CHECK.sql`: who can write payments, rent schedules and leases. Send me the rows.
3. `docs/qa/PRODUCTION_STATE_CHECK.sql`: which staged migrations production has.

## Not checked (no production access from here)
- Production data and the live access rules (the queries above cover them).
- Signed in as you or a real tenant.
- Many other landlord pages showed errors in my local browser sweep, but only because my local database is a small copy
  missing many production tables. That is not evidence of bugs in production.
