# Production Migration Approval Package

**Status: AWAITING YOUR EXPLICIT APPROVAL**  
**Do not apply to production without your explicit "approved" in this session.**

---

## Migrations in this package

| File | Type | Reversible | Depends on |
|---|---|---|---|
| `0001b_extend_leases_for_rpc.sql` | DDL — ADD COLUMN, RLS, FK | Yes — `0001b_rollback_extend_leases.sql` | `leases` + `lease_tenants` tables existing |
| `0002_lease_financial_summary_rpc.sql` | CREATE FUNCTION (SECURITY DEFINER) | Yes — `DROP FUNCTION IF EXISTS get_lease_financial_summary(uuid, date)` | `0001b` + A2 accounting engine RPCs |

**Application order: `0001b` must run before `0002`.**

---

## Migration 1: `0001b_extend_leases_for_rpc.sql`

### Schema changes

**`leases` table — ADD COLUMN IF NOT EXISTS (all additive, no existing data touched):**
- `status text NOT NULL DEFAULT 'active'` — CHECK constraint `('active','pending','expired','terminated')`
- `rent_amount numeric(10,2)` — nullable
- `notes text` — nullable
- `updated_at timestamptz NOT NULL DEFAULT now()`
- Index: `idx_leases_status ON leases (status)`
- Trigger: `leases_updated_at` — auto-sets `updated_at` on every UPDATE

**`lease_tenants` table — ADD COLUMN IF NOT EXISTS:**
- `left_at date` — nullable (soft-delete; records when a co-tenant left the lease)

**RLS policies (IF NOT EXISTS, so skipped if already present):**
- `leases`: `landlord_full_leases` (authenticated + `is_landlord()`) + `tenant_read_own_leases` (SELECT via `lease_tenants` join)
- `lease_tenants`: `landlord_full_lease_tenants`

**FK constraint (with error handler, so won't block rollout if orphan rows exist):**
- `payments_lease_id_fkey`: `payments.lease_id → leases.id ON DELETE RESTRICT`

### Safety analysis

| Concern | Assessment |
|---|---|
| Data loss | None — ADD COLUMN only; existing rows gain default values |
| Locking | Each `ADD COLUMN` takes a brief ACCESS EXCLUSIVE lock. Modern Postgres (13+) with nullable or `DEFAULT` columns rewriting happens in the heap metadata only for simple defaults; the trigger creation takes a brief lock. Expected < 1s on typical table sizes. |
| RLS enabling | `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` is idempotent and safe |
| Policy creation | Wrapped in `DO $$ ... IF NOT EXISTS` — skipped cleanly if already present |
| FK constraint | Wrapped in a `DO $$ ... EXCEPTION` block — warns but does not fail if orphan `payments.lease_id` values exist |
| Existing queries | All existing SELECT/INSERT/UPDATE on `leases` unaffected; new columns are nullable or have defaults |
| Reversal | `0001b_rollback_extend_leases.sql` removes all objects in reverse order |

### Transaction boundary
Entire migration runs inside a single `BEGIN / COMMIT`. On failure the transaction rolls back automatically and production is unchanged.

### Compatibility with deployed code
The deployed production commit (`dcb2239`) does **not** yet call `get_lease_financial_summary`. All existing API routes, frontend queries, and the A2 engine work against the existing schema. Adding these columns does not break any deployed code.

---

## Migration 2: `0002_lease_financial_summary_rpc.sql`

### What it creates
`get_lease_financial_summary(p_lease_id uuid, p_as_of date DEFAULT NULL) → jsonb`

A `SECURITY DEFINER` PostgreSQL function owned by `postgres`.

### Why SECURITY DEFINER (not SECURITY INVOKER)

The A2 engine functions (`a2_tenant_balances`, `a2_open_charges`) are RLS-scoped. When called from the backend via the service-role key, `auth.uid()` is NULL and `is_landlord()` returns false, causing these functions to return empty results. `SECURITY DEFINER` runs with the function owner's (postgres) privileges, bypassing RLS so the A2 engine has full visibility.

**This does not grant callers any extra write access** — the function is read-only SELECT-only logic.

### Authorization enforcement (explicit, inside the function)

The function enforces its own authorization before accessing any data:

```
IF v_is_landlord OR v_is_service THEN
    v_is_authorized := true;
ELSIF v_caller_uid IS NOT NULL THEN
    -- Tenant must be on this lease via lease_tenants
    SELECT EXISTS(...) INTO v_is_authorized;
END IF;

IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = 'insufficient_privilege';
END IF;
```

| Caller | Access |
|---|---|
| Landlord JWT (`is_landlord()` = true) | Full access, any lease |
| Service role (`a2_is_service()` = true) | Full access, any lease |
| Tenant JWT + member of this lease | Access to this lease only |
| Tenant JWT + not on this lease | DENIED — `insufficient_privilege` |
| Anonymous / no JWT | DENIED |

### Security controls summary

1. `SET search_path = public, pg_temp` — prevents schema injection attacks
2. Explicit authorization check before first data access
3. Strict `lease_id` filter — no cross-lease data returned
4. Granted only to `authenticated` role; `PUBLIC` explicitly revoked
5. Read-only — no INSERT/UPDATE/DELETE

### Output shape

```jsonb
{
  "lease_id":      uuid,
  "as_of":         date,
  "status":        "active"|"pending"|"expired"|"terminated",
  "start_date":    date,
  "end_date":      date|null,
  "unit_id":       uuid,
  "unit_number":   text,
  "property_id":   uuid,
  "property_name": text,
  "rent_amount":   numeric,
  "members":       [{ tenant_id, name, email }],
  "open_charges":  [{ charge_id, category, period, due_date, amount_cents, applied_cents, open_cents, days_past_due, memo }],
  "balance_cents": bigint,
  "open_cents":    bigint,
  "credit_cents":  bigint,
  "pending_cents": bigint,
  "failed_count":  integer,
  "standing":      "current"|"processing"|"balance_due"|"credit"|"unknown",
  "is_delinquent": boolean
}
```

### Financial standing logic

| Condition | `standing` | `is_delinquent` |
|---|---|---|
| `balance_cents = 0` | `current` | false |
| `balance_cents > 0` AND `pending_cents >= balance_cents` | `processing` | false |
| `balance_cents > 0` AND `pending_cents < balance_cents` | `balance_due` | true |
| `balance_cents < 0` | `credit` | false |

**Key behavior**: A pending ACH that fully covers the outstanding balance returns `standing = "processing"` and `is_delinquent = false`. This is the correct behavior for Jaida's current December 1st payment.

### Rollback
```sql
DROP FUNCTION IF EXISTS get_lease_financial_summary(uuid, date);
```
No data is affected. Dependent frontend code (not yet deployed) would need to be reverted to pre-RPC behavior.

### Transaction boundary
No transaction needed — `CREATE OR REPLACE FUNCTION` is atomic.

---

## Deployment sequence

```
-- Step 1: Run in a Supabase SQL editor or via psql (production connection string)
-- Verify: query returns no errors
\i migrations/0001b_extend_leases_for_rpc.sql

-- Step 2: Verify columns were added
SELECT column_name FROM information_schema.columns
  WHERE table_name = 'leases'
  AND column_name IN ('status','rent_amount','notes','updated_at');
-- Should return 4 rows.

-- Step 3: Verify lease_tenants
SELECT column_name FROM information_schema.columns
  WHERE table_name = 'lease_tenants' AND column_name = 'left_at';
-- Should return 1 row.

-- Step 4: Run migration 2
\i migrations/0002_lease_financial_summary_rpc.sql

-- Step 5: Smoke test (service-role context or landlord JWT)
SELECT get_lease_financial_summary('<any-valid-lease-uuid>');
-- Should return a JSON object; "Lease not found" error is expected for invalid UUIDs.
```

---

## What this enables (after approval)

Once both migrations are applied, the frontend integration can be completed:

1. **`src/lib/tenantFinancials.js`** — replace direct `a2_tenant_balances` calls with `supabase.rpc('get_lease_financial_summary', { p_lease_id })`
2. **Landlord dashboard** — rent roll, receivables, financials, attention alerts all sourced from the single authoritative RPC
3. **Tenant home** — balance, standing, pending payment state from RPC
4. **Co-tenant display** — `members` array in RPC response drives "Unit 12 — Jaida Williams & Alisia Williams" UI
5. **AI agent** — financial queries hit the RPC, not raw tables

**None of these frontend changes are blocked by the migration approval package — they can be developed in parallel against the mock/test stub and activated once the migration is applied.**

---

## Pre-deployment checklist

- [ ] Run `0001b` on a staging/restore-test copy first and verify no errors
- [ ] Confirm `leases` and `lease_tenants` tables exist in production (they do — Jaida's payment row links to them)
- [ ] Confirm `is_landlord()`, `a2_today()`, `a2_is_service()`, `a2_tenant_balances()`, `a2_open_charges()` all exist in production (they power the existing app)
- [ ] Apply `0001b` during low-traffic window (table locks < 1s each)
- [ ] Verify Step 2 and Step 3 column checks
- [ ] Apply `0002`
- [ ] Run smoke test in Step 5
- [ ] Deploy frontend integration code (separate PR after migration confirmed)

---

## Explicit approval required

**To authorize applying these migrations to production, reply:**
> "Approved — apply 0001b and 0002 to production"

The migrations will then be run via the Supabase SQL editor or `psql` with the production connection string. No other action will be taken on production data.
