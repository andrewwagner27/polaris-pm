# Database-backed tests

Real Postgres, real repo migrations, real SQL functions — no mocked balances.

```bash
docker run -d --name modusdb -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:15-alpine
npm run test:db                 # with the STAGED_ fixes applied on top
MODUS_DB_STAGED=0 npm run test:db   # production-equivalent schema only
```

- `base_schema.sql` — minimal reconstruction of the pre-migration tables (production's base schema
  is not in the repo). Columns are limited to what the migrations and functions under test use.
- `reset.sh` — drops/recreates `modus_test` on **localhost only** and applies A1, A2, A3,
  idempotency, and lease-boundary migrations in order.
- `fixture.sql` — synthetic Unit 12 shared $1,500 lease (two tenants) plus a solo tenant without
  a lease record.
- `lease-context.dbtest.mjs` — runs `fetchLeaseContext`'s `lease_tenants → leases(...)` embed against the
  real `leases` table (no `status` column) as the landlord, via a SQL adapter; uses its own `modus_test_lease`
  database so it can run alongside `lease-payments.dbtest.mjs`.

Stripe outcomes are simulated by the same row changes the webhook handler makes; these are not
Stripe test-mode transactions.
