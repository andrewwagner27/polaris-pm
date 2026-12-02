# Financial Consumer Coverage Matrix

> Generated: 2026-12-02  
> Answers requirement: "Provide a complete financial consumer coverage matrix"

This document maps every financial consumer screen/function to its authoritative data source
and verifies that `leaseByTenant` is derived from `lease_tenants` (contractual membership),
not from financial balances.

---

## Data Sources

| Source | Location | Description |
|---|---|---|
| **A2 engine** | Supabase RPCs: `a2_tenant_balances`, `a2_tenant_ledger`, `a2_open_charges`, `a2_status` | Authoritative receivables: balance cents, open charges, ledger entries, delinquency status |
| **`get_lease_financial_summary` RPC** | migration 0002 (not yet applied) | Wraps A2 engine + lease context; SECURITY DEFINER; pending approval |
| **`fetchLeaseContext`** | `src/lib/tenantFinancials.js` | Queries `lease_tenants JOIN leases`; derives `leaseByTenant` from contractual membership |
| **`fetchLandlordBalances`** | `src/lib/tenantFinancials.js` | Merges `fetchLeaseContext` (contractual) with A2 financial data |
| **`fetchTenantLedger`** | `src/lib/tenantFinancials.js` | Calls `a2_status` → `a2_tenant_ledger`; five display states |
| **`getCachedRentDue`** | `src/lib/rentCache.js` | Local cache of rent-due amount; backed by `fetchTenantLedger` |
| **Stripe** | `api/stripe-webhook.js` + `api/admin.js` | Payment method state, ACH status, payout data |
| **Direct Supabase** | Various components | `payments`, `tenant_payment_methods`, `payment_applications` tables |

---

## Consumer Matrix

| Screen / Function | File | Financial Source | leaseByTenant source | RPC-ready? | Notes |
|---|---|---|---|---|---|
| **LandlordDashboard** — rent roll summary | `src/LandlordDashboard.jsx` | `fetchLandlordBalances` → A2 engine | `fetchLeaseContext` → `lease_tenants` | Partial (waits for 0002) | Shows balance, delinquency per tenant |
| **LandlordDashboard** — payments list | `src/LandlordDashboard.jsx` | Direct: `payments` table | N/A | N/A | Raw payment rows; not financial balances |
| **LandlordDashboard** — attention alerts | `src/LandlordDashboard.jsx` | `fetchLandlordBalances` → A2 engine | `fetchLeaseContext` → `lease_tenants` | Partial | Delinquent flag from A2 |
| **Receivables** | `src/Receivables.jsx` | `accounting.js` utilities + `a2_open_charges` | N/A | No direct A2 calls | Uses accounting utilities; does not call `fetchLandlordBalances` directly |
| **LandlordFinancials** | `src/LandlordFinancials.jsx` | Direct Supabase: `payments`, `expenses` tables | N/A | N/A | Profit/loss view; not A2-dependent |
| **HomeDashboard** (tenant) | `src/HomeDashboard.jsx` | `fetchTenantBalance` → `fetchTenantLedger` → A2 | `fetchLeaseContext` via `fetchLandlordBalances` | Yes (after 0002) | Five display states; never shows $0 for ambiguous |
| **ActivityLedger** (tenant) | `src/ActivityLedger.jsx` | `fetchTenantLedger` → A2 engine | N/A | Yes (after 0002) | Ledger entries from A2 |
| **RentPaymentScreen** | `src/RentPaymentScreen.jsx` | `getCachedRentDue` → `fetchTenantLedger` → A2 | N/A | Yes (after 0002) | Displays balance before ACH initiation |
| **Wallet / payment methods** | `src/WalletScreen.jsx` | Direct: `tenant_payment_methods` table | N/A | N/A | Saved payment methods only; not balances |
| **AI financial inquiries** | `api/classify-and-route.js` → `api/_lib/tenantPaymentContext.js` | `fetchTenantLedger` → A2 engine | N/A | Yes (after 0002) | AI reads balance for context in responses |
| **Daily recap cron** | `api/cron.js` → daily-recap handler | A2 engine via service role | `lease_tenants` direct query | N/A | Cron; uses service role |
| **Late rent reminder cron** | `api/cron.js` → late-rent-reminder handler | A2 engine | `lease_tenants` direct query | N/A | Delinquency flag from A2 |
| **Autopay collect cron** | `api/cron.js` → autopay-collect handler | `tenant_payment_methods` + A2 | `lease_tenants` | N/A | Initiates ACH via Stripe |

---

## leaseByTenant derivation confirmation

`leaseByTenant` is built in `fetchLeaseContext` (`src/lib/tenantFinancials.js`):

```javascript
// Queries lease_tenants JOIN leases — contractual membership only.
// leaseByTenant is populated for EVERY tenant on a lease, including
// zero-activity tenants (no payments) and fully-paid tenants.
const { data: rows } = await supabase
  .from("lease_tenants")
  .select("tenant_id, lease_id, left_at, leases ( id, status, start_date, ... )")
  .is("left_at", null);
```

**Result**: `leaseByTenant` is derived from `lease_tenants` (contractual join), NOT from
financial balances. A tenant with zero payments and zero balance is still correctly included
in `leaseByTenant` because they appear in `lease_tenants`.

---

## Gaps

| Gap | Affected screens | Status |
|---|---|---|
| `get_lease_financial_summary` RPC not applied | HomeDashboard, ActivityLedger, RentPaymentScreen, AI context | Waiting for migration 0002 approval |
| Landlord payment lifecycle (gross/net/fees/payout) | No screen yet | Requires Stripe Connect data; not built |
| Receivables does not use A2 engine directly | Receivables.jsx | Uses accounting.js utilities; acceptable for current scope |

---

## Security notes

- `fetchLandlordBalances` merges contractual `lease_tenants` data with A2 data at the application layer. No cross-tenant data leaks — each call is scoped to the authenticated landlord's property.
- `fetchTenantLedger` uses `a2_status` + `a2_tenant_ledger` RPCs which enforce tenant-scoped RLS in the DB.
- Saved payment methods (`tenant_payment_methods`) are private per tenant — the query in `WalletScreen` and `RentPaymentScreen` is scoped to `auth.uid()`. Co-tenants cannot see each other's saved payment methods.
