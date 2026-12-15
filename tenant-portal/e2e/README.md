# E2E QA Environment

Authenticated browser tests for the Modus tenant portal using Playwright.

## Bank linking in Stripe test mode

Run `npm run test:bank` from `tenant-portal` with Node 24, Chromium installed
(`npx playwright install chromium`), port 5173 free, and a migrated local Supabase
instance on port 54321. This standalone test creates its own residents. It does
not use the saved QA sessions or the tenant credentials below.

Supply these environment variables in the test process only.

- `LOCAL_ANON` and `LOCAL_SERVICE` are the local Supabase anon and service role keys.
- `BANK_TEST_PUBLIC` and `BANK_TEST_SECRET` are a matching Stripe test key pair.
  The secret needs customer and SetupIntent access plus read access to charges
  and PaymentIntents. Keep credentials out of Git.

The browser runs instant linking, hosted microdeposit verification, and recovery
after an injected save failure. It uses the local Edge Function source in Node,
checks the resident can read the saved bank after reload, retries concurrently,
and checks for zero charges, zero PaymentIntents, and disabled autopay.
Local fixtures are removed. Stripe retains test-mode records.

The standard `npm test` suite checks the migration SQL without credentials.
Run the browser suite separately before releasing bank setup changes.

## Prerequisites

1. Local Supabase running: `npx supabase start` (from the repo root)
2. Dev server can start: `npm run dev` (from `tenant-portal/`)
3. Playwright installed: `npm install` (already done if you see this file)

## Setup

### 1. Create `.env.e2e` (once)

```
# Supabase local
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0
SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU

# Test credentials
E2E_LANDLORD_EMAIL=landlord@modus.test
E2E_LANDLORD_PASSWORD=MōdusTest123!
E2E_TENANT_EMAIL=jaida@modus.test
E2E_TENANT_PASSWORD=MōdusTest123!
E2E_TENANT2_EMAIL=alisia@modus.test
E2E_TENANT2_PASSWORD=MōdusTest123!
```

### 2. Seed QA data (once per fresh Supabase instance)

```
node e2e/seed-qa.js
```

This creates:
- **Landlord** user (`landlord@modus.test`)
- **Jaida Williams** (primary tenant, Lease B current)
- **Alisia Williams** (co-tenant, Lease B current)
- **Lease A** (historical, 2025) — former tenants
- **Lease B** (current, 2026) — Jaida + Alisia, $1,500 balance
- **Lease C** (future, 2027) — pending
- **Jaida's pending ACH** — $1,500 (`pi_QA_TEST_PENDING_001`)

> **Note**: A2 accounting rows need to be created separately via the A2 backfill script or by running the production migration with QA data. Without A2 rows, balance-dependent tests will show "Not tracked".

### 3. Run tests

```
npx playwright test                          # all E2E tests
npx playwright test landlord/               # landlord flows only
npx playwright test tenant/                 # Jaida's flows only
npx playwright test co-tenant/              # Alisia's isolation tests
npx playwright test --ui                    # interactive mode
```

## Test scenarios covered

| File | Scenario |
|------|----------|
| `auth.setup.js` | Auth session setup for all three roles |
| `landlord/dashboard.spec.js` | Landlord Home, Rent Roll, Financials, Receivables |
| `tenant/payment.spec.js` | Jaida's payment screen, autopay unavailable, payment isolation |
| `co-tenant/isolation.spec.js` | Alisia's view, cross-tenant bank isolation |

## Critical isolation invariants

These are tested explicitly and must never be relaxed:
- Jaida must NEVER see Alisia's saved bank account
- Alisia must NEVER see Jaida's saved bank account
- Historical Lease A payments must NOT appear in Lease B views

## Stripe test mode

To test live ACH flows with Stripe test mode:
1. Set `STRIPE_SECRET_KEY=sk_test_...` in `supabase/functions/.env`
2. Run `stripe listen --forward-to localhost:54321/functions/v1/stripe-webhook`
3. Use the WHSEC printed by `stripe listen` as `STRIPE_WEBHOOK_SECRET`
4. Run `tests/stripe-lifecycle-test.ps1` for the full ACH lifecycle
