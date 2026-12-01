# QA Infrastructure Guide
*Created: 2026-12-01 · For use by Claude Code sessions and developers*

## Overview

QA accounts and test scenarios are isolated to **local Supabase** (port 54321 / 55432).
Production Supabase is never touched for QA purposes.

## Local Supabase

The local Supabase stack runs at:
- **API**: http://localhost:54321
- **Studio**: http://localhost:54323
- **DB**: postgresql://postgres:postgres@localhost:54322/postgres
- **Restore-test PG**: postgresql://postgres:postgres@localhost:55432/postgres

Start local stack: `npx supabase start` (from `tenant-portal/`)

## QA Accounts

Credentials are stored in `.env.test.local` (outside the repository — see below).

### Single-tenant scenario
| Role | Email | Notes |
|------|-------|-------|
| Landlord | qa-landlord@modus.test | Local Supabase auth only |
| Tenant | qa-tenant-solo@modus.test | Unit A1, single occupant |

### Multi-tenant (co-tenant) scenario
| Role | Email | Notes |
|------|-------|-------|
| Co-tenant 1 | qa-cotenant-primary@modus.test | Unit B2, primary co-tenant |
| Co-tenant 2 | qa-cotenant-secondary@modus.test | Unit B2, secondary co-tenant |

## Credential Management

Credentials are stored in **`.env.test.local`** at the project root.
This file is in `.gitignore` and must never be committed.

Format:
```
QA_LANDLORD_EMAIL=qa-landlord@modus.test
QA_LANDLORD_PASSWORD=<generated>
QA_TENANT_SOLO_EMAIL=qa-tenant-solo@modus.test
QA_TENANT_SOLO_PASSWORD=<generated>
QA_COTENANT_PRIMARY_EMAIL=qa-cotenant-primary@modus.test
QA_COTENANT_PRIMARY_PASSWORD=<generated>
QA_COTENANT_SECONDARY_EMAIL=qa-cotenant-secondary@modus.test
QA_COTENANT_SECONDARY_PASSWORD=<generated>
QA_SUPABASE_URL=http://localhost:54321
QA_SUPABASE_ANON_KEY=<local anon key from supabase status>
```

## Stripe Test Mode

Use Stripe test keys (prefix `sk_test_`) for all QA payment flows.
Test cards: https://stripe.com/docs/testing
ACH test: Use Stripe-provided test routing/account numbers.

Do NOT use real payment methods in QA.

## Seed Data Location

QA seed data: `supabase/seed/qa/`
- `qa_users.sql` — auth.users inserts
- `qa_tenants.sql` — tenants, units, leases
- `qa_leases.sql` — lease_tenants junction for co-tenant scenario

Apply with: `psql postgresql://postgres:postgres@localhost:54321/postgres < supabase/seed/qa/qa_users.sql`

## Mobile E2E Tests

Blocked tests at 375px viewport (balance consistency, bank persistence, logout/login) require:
1. Local Supabase running
2. `.env.test.local` populated
3. Dev server running: `npm run dev`
4. Test runner: `node --test tests/mobile-e2e-authenticated.test.mjs`

See `tests/mobile-ux.test.mjs` for existing mobile layout regression tests.

## QA Data Isolation

QA records must not appear in:
- Production Supabase (different project — no connection possible from local)
- Production Stripe (use test-mode keys only)
- Tenant communications / SMS / email (QA accounts use `.modus.test` domain)
- Financial reports or ledger summaries

## Usage in Claude Code Sessions

A future session can use these accounts by:
1. Reading `.env.test.local` (outside repo — session needs file access permission)
2. Connecting to local Supabase: `createClient(process.env.QA_SUPABASE_URL, process.env.QA_SUPABASE_ANON_KEY)`
3. Signing in with test credentials to get a session token

**Never use Jaida's production credentials or modify her pending payment.**
