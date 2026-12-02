# Production Migration Approval Package

**Status: AWAITING YOUR EXPLICIT APPROVAL**  
**Do not apply to production without your explicit "approved" in this session.**

---

## Migrations in this package

| File | Type | Reversible | Depends on |
|---|---|---|---|
| `0001b_extend_leases_for_rpc.sql` | DDL — ADD COLUMN, RLS, FK | Yes — `0001b_rollback_extend_leases.sql` | `leases` + `lease_tenants` tables existing |
| `0002_lease_financial_summary_rpc.sql` | CREATE FUNCTION (SECURITY DEFINER) | Yes — `DROP FUNCTION IF EXISTS get_lease_financial_summary(uuid, date)` | `0001b` + A2 accounting engine RPCs |
| `0003_message_integrity.sql` | DDL — ADD COLUMN, trigger | Yes — see rollback below | `messages`, `auth.users`, `properties` tables existing |

**Application order: `0001b` → `0002` → `0003` (each is independently safe; 0003 does not depend on 0001b/0002).**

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

-- Step 6: Run migration 3 (independently safe; order relative to 0001b/0002 does not matter)
\i migrations/0003_message_integrity.sql

-- Step 7: Verify columns
SELECT column_name FROM information_schema.columns
  WHERE table_name = 'messages'
  AND column_name IN ('original_body','legal_hold','edited_at','edit_history','is_automated');
-- Should return 5 rows.

-- Step 8: Verify trigger
SELECT tgname FROM pg_trigger WHERE tgname = 'protect_message_integrity';
-- Should return 1 row.

-- Step 9: Smoke test legal-hold enforcement
-- (Run as service role; adjust ID to any real message row)
BEGIN;
  UPDATE messages SET legal_hold = true WHERE id = '<any-message-uuid>';
  UPDATE messages SET body = 'tampered' WHERE id = '<any-message-uuid>';
  -- Above UPDATE should RAISE EXCEPTION 'message_integrity: cannot modify body...'
ROLLBACK;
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

## Migration 3: `0003_message_integrity.sql`

### What it adds (all additive, no existing data removed)

**`messages` table — ADD COLUMN IF NOT EXISTS:**
- `is_ai_message boolean GENERATED ALWAYS AS (sender_id IS NULL OR agent_name IS NOT NULL) STORED` — computed, immutable
- `property_id uuid` — references `properties(id)`, backfilled from tenant→unit→property
- `lease_id uuid` — soft ref (no FK; leases added in separate migration)
- `delivered_at timestamptz` — delivery audit
- `edited_at timestamptz` — when body was last changed
- `edited_by uuid` — who changed it (references `auth.users`)
- `edit_history jsonb DEFAULT '[]'` — append-only array of `{body, edited_at, edited_by}`
- `is_automated boolean DEFAULT false` — workflow-generated messages
- `original_body text` — first body value, captured automatically on first UPDATE by trigger
- `legal_hold boolean DEFAULT false` — blocks body edits and DELETE via trigger

**Trigger `protect_message_integrity` (BEFORE UPDATE OR DELETE):**
- If `legal_hold = true` on the existing row: raises exception blocking DELETE and body changes
- On first body UPDATE (while not held): sets `original_body` = old body, appends to `edit_history`, sets `edited_at`

**Indexes:**
- `idx_messages_property_created` — landlord export queries
- `idx_messages_lease_id` — lease-scoped queries
- `idx_messages_legal_hold` — partial index for held messages only

### Safety analysis

| Concern | Assessment |
|---|---|
| Data loss | None — ADD COLUMN only; trigger only affects new body edits |
| Locking | Each `ADD COLUMN` takes a brief ACCESS EXCLUSIVE lock. `is_ai_message` is a computed column — Postgres rewrites no rows, adds metadata only. Expected < 2s. |
| Backfill UPDATE | Sets `property_id` only where currently NULL — does not modify body or any financial data |
| Trigger scope | Only fires on `UPDATE … SET body` or `DELETE`; row reads and `read`/`legal_hold`/`delivered_at` updates are unaffected |
| Existing code | No existing code path sets `legal_hold = true`, so the trigger block cannot fire in production until a landlord explicitly toggles it |
| Reversal | See rollback instructions below |

### Rollback

```sql
DROP TRIGGER IF EXISTS protect_message_integrity ON messages;
DROP FUNCTION IF EXISTS fn_protect_message_integrity();
ALTER TABLE messages
  DROP COLUMN IF EXISTS is_ai_message,
  DROP COLUMN IF EXISTS property_id,
  DROP COLUMN IF EXISTS lease_id,
  DROP COLUMN IF EXISTS delivered_at,
  DROP COLUMN IF EXISTS edited_at,
  DROP COLUMN IF EXISTS edited_by,
  DROP COLUMN IF EXISTS edit_history,
  DROP COLUMN IF EXISTS is_automated,
  DROP COLUMN IF EXISTS original_body,
  DROP COLUMN IF EXISTS legal_hold;
DROP INDEX IF EXISTS idx_messages_property_created;
DROP INDEX IF EXISTS idx_messages_lease_id;
DROP INDEX IF EXISTS idx_messages_legal_hold;
```

### Frontend changes (already committed, activate on migration apply)

| File | Change |
|---|---|
| `src/lib/conversationExport.js` | New — PDF export helper using jspdf; client-side only, no external calls |
| `src/LandlordMessages.jsx` | "Export PDF" button in chat header; per-message 🔒/🔓 legal-hold toggle |

---

## Pre-deployment checklist

- [ ] Run `0001b` on a staging/restore-test copy first and verify no errors
- [ ] Confirm `leases` and `lease_tenants` tables exist in production (they do — Jaida's payment row links to them)
- [ ] Confirm `is_landlord()`, `a2_today()`, `a2_is_service()`, `a2_tenant_balances()`, `a2_open_charges()` all exist in production (they power the existing app)
- [ ] Apply `0001b` during low-traffic window (table locks < 1s each)
- [ ] Verify Step 2 and Step 3 column checks
- [ ] Apply `0002`
- [ ] Run smoke test in Step 5
- [ ] Apply `0003` (independent; any order after 0001b/0002, or alone)
- [ ] Verify columns (Step 7) and trigger (Step 8)
- [ ] Run legal-hold smoke test (Step 9) in a transaction that is rolled back
- [ ] Deploy frontend integration code (separate PR after migration confirmed)

---

## Explicit approval required

**To authorize applying these migrations to production, reply:**
> "Approved — apply 0001b and 0002 to production"

To authorize migration 3 separately (communication record integrity):
> "Approved — apply 0003 to production"

The migrations will then be run via the Supabase SQL editor or `psql` with the production connection string. No other action will be taken on production data.
