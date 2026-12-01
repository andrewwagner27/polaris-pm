# Lease-Level Financial Architecture

**Non-negotiable accounting invariant. Do not introduce workarounds to this model.**

## Core principle

**`lease_id` is the authoritative financial boundary for rent obligations.**

A rent charge belongs to a lease, not to an individual tenant. When multiple tenants share a unit, they share one lease and therefore one rent obligation — not separate parallel obligations.

## Schema

```
leases           (id, unit_id, start_date, end_date)         — one per active unit
lease_tenants    (lease_id, tenant_id, joined_at)             — PK (lease_id, tenant_id)
tenant_charges   (lease_id, tenant_id nullable, ...)          — Rent charges: tenant_id IS NULL
payments         (lease_id, tenant_id, ...)                   — retains payer attribution
```

**Rent charges:** `category = 'Rent'` AND `source = 'schedule'` MUST have `lease_id IS NOT NULL` and `tenant_id IS NULL`. The charge belongs to the lease, not to either tenant. Violation of this invariant breaks `a2_pay_rent_internal` for every tenant on the lease.

**Payments:** retain `tenant_id` to identify who paid, but are matched against the lease's open charges via `lease_id`. Both co-tenants see the same reduced balance after any payment against their shared lease.

## Functions

| Function | Purpose |
|---|---|
| `a2_pay_rent_internal(tenant_id)` | Returns `payable_cents` for a tenant by looking up their lease, summing lease-level charges, subtracting pending+succeeded payments against the lease |
| `a2_open_charges_internal(as_of, tenant_filter)` | Returns open charges; lease-owned rows have `tenant_id IS NULL` |
| `a2_tenant_balances(...)` | Fans out lease-level balances to each `lease_tenants` member so the landlord sees one row per tenant |
| `acquire_payment_token(tenant, context, lease_id)` | Lease-scoped idempotency token; prevents co-tenants from simultaneously acquiring tokens for the same obligation |

## Frontend rules

**Aggregate reporting** (`balanceTotals`, rent rolls, receivables totals, dashboard KPIs):
- Deduplicate by `lease_id` using a `seenLeases` Set before summing
- Never count a shared lease obligation more than once
- See `src/lib/accounting.js: balanceTotals`

**Per-tenant display** (`byTenant` map, `rentStanding`, tenant detail):
- Each tenant correctly shows the full shared balance — this is intentional, not a bug
- `fetchLandlordBalances` accumulates across all rows for a given `tenant_id`; never overwrites
- See `src/lib/tenantFinancials.js: fetchLandlordBalances`

**Edge Function** (`create-payment-intent`):
- Looks up `lease_tenants` to resolve `lease_id` before acquiring a token
- If `lease_tenants` returns an error with code `42P01` (table does not exist), falls back to tenant-level token — this is the pre-migration compatibility path only
- Any other error from `lease_tenants` is unexpected and surfaces a 503 — it must NOT silently downgrade to tenant-level payment auth
- Stores `lease_id` on the payment record for correct balance accounting

## Triggers

The `a2_charge_guard` trigger enforces immutability on `tenant_charges`. Any migration that updates existing Rent charges (e.g. to set `lease_id`) must `DISABLE TRIGGER a2_charge_guard` before the UPDATE and `ENABLE` after. The same applies to `a3_apply_charges`.

## Rent roll expectation

For every active unit with multiple tenants:
- Exactly one `leases` row
- One `lease_tenants` row per tenant on that lease
- Rent charges have `lease_id = <that lease>` and `tenant_id IS NULL`
- The landlord rent roll shows one $1,500 obligation for the unit, with both tenants listed
- Neither tenant is designated as the financial owner — the lease is

## Tests

`tests/lease-financial-boundary.test.mjs` — permanent regression tests covering:
- `balanceTotals` deduplication for co-tenant fan-out rows
- `fetchLandlordBalances` accumulation (not overwrite) for multi-row tenants
- `rentStanding` shared balance for both co-tenants

## History

**2026-12-01** — P0 incident: Jaida Williams (Unit 12, Clifton Manor) saw $0 on Pay Rent because all 5 `tenant_charges` for Unit 12 were owned by `tenant_id=Alisia Williams`. `a2_pay_rent_internal(Jaida)` found no charges, returned `payable_cents: 0`. Fixed by migration `20261201000000_lease_financial_boundary` which migrated all Unit 12 Rent charges to `lease_id` ownership and established this architecture across all 12 Clifton Manor units.
