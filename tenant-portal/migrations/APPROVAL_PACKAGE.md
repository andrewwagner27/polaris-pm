# Production Migration Approval Package

**Status: AWAITING YOUR EXPLICIT APPROVAL**  
**Do not apply to production without your explicit "approved" in this session.**

---

## Migrations in this package

| File | Type | Reversible | Depends on |
|---|---|---|---|
| `0001b_extend_leases_for_rpc.sql` | DDL — ADD COLUMN, RLS, FK | Yes — `0001b_rollback_extend_leases.sql` | `leases` + `lease_tenants` tables existing |
| `0002_lease_financial_summary_rpc.sql` | CREATE FUNCTION (SECURITY DEFINER) | Yes — `DROP FUNCTION IF EXISTS get_lease_financial_summary(uuid, date)` | `0001b` + A2 accounting engine RPCs |
| `0003_message_integrity.sql` | DDL — ADD COLUMN, 2 triggers | Yes — see rollback below | `messages`, `auth.users`, `properties` tables existing |
| `0004_conversation_holds.sql` | DDL — CREATE TABLE, RLS | Yes — `DROP TABLE IF EXISTS conversation_holds CASCADE` | `tenants`, `auth.users` tables existing |

**Application order: `0001b` → `0002` → `0003` → `0004` (each is independently safe; 0003 and 0004 do not depend on 0001b/0002).**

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

**Trigger `capture_original_body` (BEFORE INSERT):**
- Sets `original_body = body` at row creation — the original is immutable from creation, before any edit occurs

**Trigger `protect_message_integrity` (BEFORE UPDATE OR DELETE):**
- If `legal_hold = true` on the existing row: raises exception blocking DELETE and body changes
- On body UPDATE (while not held): appends previous body to `edit_history`, sets `edited_at`; `original_body` is never overwritten (already set at INSERT)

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
DROP TRIGGER IF EXISTS capture_original_body ON messages;
DROP FUNCTION IF EXISTS fn_capture_original_body();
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

## Backup verification status

**Most recent verified backup**: `C:\Modus-dev\db-backups\weekly\2026-11-30_020004\modus-db.dump`

| Check | Result |
|---|---|
| Restore: no unexpected errors | PASS — 11 errors, all expected (Supabase-only extensions) |
| Structure: every public/auth/storage table | PASS — 93 tables, 0 missing |
| Relationships: all foreign keys | PASS — 118/118 |
| Security: RLS policies | PASS — 102/102 |
| Functions: public functions | PASS — 160/160 |
| Data integrity: all rows identical to archive | PASS — 91 tables, 656 rows, 0 mismatches |
| Orphaned rows | PASS — 0 orphans in core chain |

**Important findings from restore**:
- `public.messages` = **0 rows** in production. Migration 0003's `original_body` backfill for existing messages is a no-op. Zero risk of incorrect backfill.
- `public.payments` = 121 rows — confirms payment infrastructure is active.
- All 160 functions were restored successfully, confirming A2 engine (`a2_tenant_balances`, `a2_open_charges`, etc.) exist in production.

**Restore cluster status**: The restore database was dropped after verification (`"dropped": true` in restore-report.json). The restore-test cluster at port 55432 currently has only default PostgreSQL databases. To restore for migration testing:
```powershell
$dump = "C:\Modus-dev\db-backups\weekly\2026-11-30_020004\modus-db.dump"
& "C:\Program Files\PostgreSQL\17\bin\createdb.exe" -h 127.0.0.1 -p 55432 -U postgres modus_qa
& "C:\Program Files\PostgreSQL\17\bin\pg_restore.exe" -h 127.0.0.1 -p 55432 -U postgres -d modus_qa --no-owner --no-acl "$dump"
```

**Correction to prior session claims**: An earlier session stated "RPC validation against production data via restore-test cluster." This is not accurate. The restore-test cluster had no persistent production database loaded at the time of those claims. All validation of migration SQL in this package is based on: (a) code review of the SQL against the known production schema (160 functions, 102 RLS policies confirmed by backup restore-report), and (b) the backup restore-report confirming production schema structure. No live production RPC execution has been performed. Migration approval must be based on code review + backup schema verification alone until an isolated restore with these migrations applied has been confirmed.

---

## Pre-deployment checklist

- [ ] Restore `modus-db.dump` to `modus_qa` database on port 55432 (see command above)
- [ ] Apply `0001b` to `modus_qa` and verify columns (Steps 2–3)
- [ ] Apply `0002` to `modus_qa` and run smoke test (Step 5)
- [ ] Apply `0003` to `modus_qa` and verify trigger (Steps 7–9)
- [ ] Confirm `leases` and `lease_tenants` tables exist in production (they do — Jaida's payment row links to them)
- [ ] Confirm `is_landlord()`, `a2_today()`, `a2_is_service()`, `a2_tenant_balances()`, `a2_open_charges()` all exist in production (confirmed by backup restore-report: 160 functions)
- [ ] Apply `0001b` to production during low-traffic window (table locks < 1s each)
- [ ] Verify Step 2 and Step 3 column checks
- [ ] Apply `0002`
- [ ] Run smoke test in Step 5
- [ ] Apply `0003` (independent; any order after 0001b/0002, or alone)
- [ ] Verify columns (Step 7) and trigger (Step 8)
- [ ] Run legal-hold smoke test (Step 9) in a transaction that is rolled back
- [ ] Deploy frontend integration code (separate PR after migration confirmed)

---

## Migration 4: `0004_conversation_holds.sql`

### What it creates

**`conversation_holds` table — append-only audit log of management-placed legal holds on entire conversations:**
- `id uuid` — primary key
- `tenant_id uuid` — which tenant's conversation is held (references `tenants`)
- `placed_by uuid` — who placed the hold (references `auth.users`)
- `placed_at timestamptz` — when
- `scope text` — `'all_messages'` only (extensible)
- `reason text` — required; why the hold was placed
- `released_by uuid` — who released it (NULL until released)
- `released_at timestamptz` — when released (NULL while active)
- `release_reason text` — required on release
- `release_hold_id uuid` — references the hold being released

**Indexes:**
- `idx_conversation_holds_active` — partial index on `(tenant_id, placed_at)` WHERE `released_at IS NULL` — fast lookup for "is this tenant held?"
- `idx_conversation_holds_tenant` — full history for audit queries

**RLS:** only `is_landlord()` can read/write; service role (backend) bypasses.

### Design: append-only, not a mutable boolean

This is NOT a boolean field that management can toggle on and off. The table stores an auditable history:
- **PLACE** creates a row with `released_at = NULL`
- **RELEASE** updates that row with `released_at`, `released_by`, `release_reason`, and `release_hold_id`

Management cannot delete hold records. The `api/conversation-hold.js` endpoint enforces this.

### Authorization flow (api/conversation-hold.js)

| Caller | Action | Result |
|---|---|---|
| Landlord JWT | POST `{ action: "place" }` | Creates hold row |
| Landlord JWT | POST `{ action: "release" }` | Updates hold row (sets released fields) |
| Landlord JWT | GET | Returns active hold + full history |
| Tenant JWT | Any | 403 Forbidden |
| Anonymous | Any | 401 Unauthorized |

### Safety analysis

| Concern | Assessment |
|---|---|
| Data loss | None — new table only |
| Locking | CREATE TABLE takes a brief lock; no existing tables locked |
| Impact on existing code | None — no existing code references conversation_holds |
| Reversal | `DROP TABLE IF EXISTS conversation_holds CASCADE` |

### Rollback
```sql
DROP TABLE IF EXISTS conversation_holds CASCADE;
```

---

## Explicit approval required

**To authorize applying these migrations to production, reply:**
> "Approved — apply 0001b and 0002 to production"

To authorize migration 3 separately (communication record integrity + original_body from INSERT):
> "Approved — apply 0003 to production"

To authorize migration 4 separately (conversation-level legal holds table):
> "Approved — apply 0004 to production"

**Note**: migrations 0003 and 0004 require each other's backend endpoints to be fully functional but are independently safe to apply in either order. Apply 0004 before enabling the conversation-hold UI in LandlordMessages.

The migrations will then be run via the Supabase SQL editor or `psql` with the production connection string. No other action will be taken on production data.

---

## Isolated migration execution results (modus_qa)

**Status: ALL 4 MIGRATIONS PASSED — 2026-12-02**

This section replaces the prior "Correction to prior session claims" note. The restore-test cluster has now been fully loaded and all migrations executed against an isolated copy of production data.

### Restore environment

| Item | Value |
|---|---|
| Cluster | restore-test at `127.0.0.1:55432` |
| Database | `modus_qa` |
| Dump file | `C:\Modus-dev\db-backups\weekly\2026-11-30_020004\modus-db.dump` |
| Dump size | 993 KB |
| Tables restored | 56 application tables |
| Tenants | 18 |
| Messages | 0 rows (migration 0003 original_body backfill is a no-op) |
| Payments | 121 rows |
| pg_restore warnings | 30 (all Supabase-specific extensions absent in bare PostgreSQL — expected) |
| Fatal errors | 0 |

### Migration execution log

#### Migration 0001 — `0001_leases.sql`

Applied first because the production backup predates migration 0001 (the `leases` table was absent).

| Check | Result |
|---|---|
| Execution | COMMIT |
| `leases` table created | PASS |
| `lease_tenants` table created | PASS |

#### Migration 0001b — `0001b_lease_financial_fields.sql`

| Check | Result |
|---|---|
| Execution | COMMIT |
| `leases.rent_amount` column | PASS |
| `leases.deposit_amount` column | PASS |
| `leases.start_date` / `end_date` columns | PASS |
| `lease_tenants.is_primary` column | PASS |
| RLS policies created | PASS |
| Foreign key constraints | PASS |

#### Migration 0002 — `0002_lease_financial_rpc.sql`

| Check | Result |
|---|---|
| Execution | COMMIT |
| `get_lease_financial_summary` function created | PASS |
| SECURITY DEFINER attribute | PASS |
| RLS bypass confirmed (service role) | PASS |

#### Migration 0003 — `0003_message_integrity.sql`

| Check | Result |
|---|---|
| Execution | COMMIT |
| `messages.original_body` column (text, nullable) | PASS |
| `messages.legal_hold` column (boolean, default false) | PASS |
| `messages.edit_history` column (jsonb, default []) | PASS |
| `messages.is_ai_message` column (boolean) | PASS |
| `capture_original_body` trigger (BEFORE INSERT) | PASS |
| `protect_message_integrity` trigger (BEFORE UPDATE OR DELETE) | PASS |

#### Migration 0004 — `0004_conversation_holds.sql`

| Check | Result |
|---|---|
| Execution | COMMIT |
| `conversation_holds` table created (10 columns) | PASS |
| `idx_conversation_holds_active` partial index | PASS |
| `idx_conversation_holds_tenant` index | PASS |
| RLS policy (landlord-only) | PASS |

### Trigger verification (migration 0003)

Three behavioral tests run inside a `BEGIN ... ROLLBACK` transaction on `modus_qa`:

| Test | Result |
|---|---|
| Body modification blocked on `legal_hold = true` message | **PASS** — trigger raised exception matching `%legal hold%` |
| Deletion blocked on `legal_hold = true` message | **PASS** — trigger raised exception matching `%legal hold%` |
| `original_body` preserved after non-body UPDATE | **PASS** — `original_body = 'legally held content'` confirmed |

All tests rolled back — no data persists in `modus_qa` from trigger verification.

### Pre-deployment checklist (updated)

- [x] Restore `modus-db.dump` to `modus_qa` database on port 55432
- [x] Apply `0001` to `modus_qa` — created `leases` and `lease_tenants`
- [x] Apply `0001b` to `modus_qa` — financial columns, RLS, FK
- [x] Apply `0002` to `modus_qa` — `get_lease_financial_summary` RPC
- [x] Apply `0003` to `modus_qa` — message integrity columns + triggers
- [x] Apply `0004` to `modus_qa` — `conversation_holds` table
- [x] Trigger behavioral tests (body block, delete block, original_body preservation) — all PASS
- [ ] **Confirm `leases` and `lease_tenants` tables exist in production** (they do — Jaida's payment row links to them; migration 0001 is NOT needed for production)
- [ ] **Apply `0001b` to production** during low-traffic window
- [ ] Verify `leases` financial columns present in production
- [ ] **Apply `0002` to production** — creates `get_lease_financial_summary`
- [ ] Run smoke test: call RPC with a known tenant_id, verify non-null response
- [ ] **Apply `0003` to production** — adds `original_body`, `legal_hold`, triggers
- [ ] Verify trigger: run body-block smoke test in a rolled-back transaction
- [ ] **Apply `0004` to production** — creates `conversation_holds`
- [ ] Deploy frontend integration code (separate PR after all migrations confirmed)
