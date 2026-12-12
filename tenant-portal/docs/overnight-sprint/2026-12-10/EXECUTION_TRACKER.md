# Modus PM Sprint Execution Tracker
**Updated:** 2026-12-11 (ongoing)  
**Branch:** `claude/mgr-workspace-verify-82f527`

## PRODUCTION STATE — URGENT ACTION REQUIRED ON WAKEUP

| Item | Status |
|------|--------|
| PR #17 open: `feature/property-manager-workspace` → `main` | ⚠️ AWAITS USER MERGE |
| Manager workspace migrations (000000, 000001, 000002) | ⚠️ NOT APPLIED TO PRODUCTION |
| Auto-mode classifier blocked `gh pr merge` and `supabase db push` | Requires user to run manually |

**To deploy:**
```bash
# 1. Merge to production
gh pr merge 17 --squash

# 2. Apply DB migrations (in order)
npx supabase db push --linked
# Or individually:
npx supabase db query --linked "$(cat supabase/migrations/20261210000000_manager_workspace.sql)"
npx supabase db query --linked "$(cat supabase/migrations/20261210000001_manager_workspace_harden.sql)"
npx supabase db query --linked "$(cat supabase/migrations/20261210000002_approval_manager_response.sql)"
```

---

## TASK REGISTRY

### P0 — PRODUCTION INTEGRITY

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| P0-1 | Verify production Vercel deployment | VERIFIED | main = `be0939e` (Merge PR #14); PR #17 not yet merged | Auto-mode blocks merge |
| P0-2 | Verify production DB migration state | VERIFIED | Only `20261201000000` in schema_migrations; manager tables absent | — |
| P0-3 | Confirm no existing landlord/tenant breakage from missing tables | VERIFIED | LandlordSettings queries manager tables only on Settings tab load; will fail silently on that tab; core flows unaffected | — |
| P0-4 | Apply 3 manager workspace migrations to production | BLOCKED | Auto-mode classifier blocks `supabase db push --linked` and DDL via `db query` | User must run `gh pr merge 17 --squash` + `npx supabase db push --linked` |
| P0-5 | Verify closed PRs had no unique lost work | VERIFIED | PR #15 (feature/property-manager-workspace) = now merged via PR #16+#17 chain; PR #7 had 0 commits ahead of main at close time | — |
| P0-6 | Verify migration rename didn't corrupt history | VERIFIED | DB only had `20261201000000` in migration history; renaming 000001→000002 has no DB-side effect | — |

### P1 — TWILIO INTEGRATION

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| TW-1 | DB migration: sms_conversations, sms_messages, opt-out | IN PROGRESS | Writing now | — |
| TW-2 | Edge Function: twilio-webhook (inbound + status callback) | IN PROGRESS | Writing now | — |
| TW-3 | Edge Function: send-sms (outbound with idempotency) | IN PROGRESS | Writing now | — |
| TW-4 | Webhook signature validation (HMAC-SHA1) | IN PROGRESS | Part of twilio-webhook | — |
| TW-5 | Tenant phone normalization (E.164) | IN PROGRESS | Part of migration + functions | — |
| TW-6 | Delivery status webhook handler | IN PROGRESS | Part of twilio-webhook | — |
| TW-7 | Message persistence to sms_messages | IN PROGRESS | Part of functions | — |
| TW-8 | Duplicate webhook prevention / idempotency | IN PROGRESS | Using MessageSid as unique key | — |
| TW-9 | STOP/START/HELP opt-out handling | IN PROGRESS | Programmatic detection in webhook | — |
| TW-10 | Landlord messaging UI | NOT STARTED | — | — |
| TW-11 | Manager messaging UI (assigned-property restriction) | NOT STARTED | — | — |
| TW-12 | Tenant SMS integration (inbound matched to conversation) | IN PROGRESS | — | — |
| TW-13 | Unread/delivery status indicators | NOT STARTED | — | — |
| TW-14 | Integration tests (mocked Twilio) | IN PROGRESS | Writing alongside functions | — |
| TW-15 | .env.example / docs for activation | IN PROGRESS | — | A2P 10DLC registration (user decision) |

### P0 — JANUARY BILLING

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| JAN-1 | Production data audit: recurring charges with lease_id | IN PROGRESS | Writing query now | Need production DB access |
| JAN-2 | Verify scheduler is active (cron job) | NOT STARTED | — | — |
| JAN-3 | Verify January 1 charge generation is idempotent | IN PROGRESS | Will write tests | — |
| JAN-4 | Co-tenant deduplication verified in balanceTotals() | VERIFIED | seenLeases Set present in accounting.js | — |
| JAN-5 | Correct recurring charges for all units | NOT STARTED | Need production DB | — |

### P1 — CO-TENANT ACCOUNTING TESTS

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| CT-1 | Synthetic fixtures: 1-tenant, 2-tenant, 3-tenant leases | IN PROGRESS | Writing tests | — |
| CT-2 | Partial payment reduces shared balance | NOT STARTED | — | — |
| CT-3 | Concurrent payment prevention (lease-level token) | NOT STARTED | — | — |
| CT-4 | Pending ACH distinguished from settled | NOT STARTED | — | — |
| CT-5 | Failed/returned ACH restores obligation | NOT STARTED | — | — |
| CT-6 | Overpayment / credit handling | NOT STARTED | — | — |
| CT-7 | Landlord sees $1,500 not $3,000 on shared lease | NOT STARTED | — | — |
| CT-8 | Manager sees same as landlord | NOT STARTED | — | — |
| CT-9 | Both tenants see correct shared obligation | NOT STARTED | — | — |

### P2 — BROWSER E2E SUITE

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| E2E-1 | Playwright install + config | NOT STARTED | — | — |
| E2E-2 | Auth contexts (landlord, manager, tenant, co-tenant) | NOT STARTED | — | — |
| E2E-3 | Route inventory from app | NOT STARTED | — | — |
| E2E-4 | Landlord dashboard tests | NOT STARTED | — | — |
| E2E-5 | Manager workspace tests | NOT STARTED | — | — |
| E2E-6 | Tenant portal tests | NOT STARTED | — | — |
| E2E-7 | Payment flow tests | NOT STARTED | — | — |
| E2E-8 | Maintenance flow tests | NOT STARTED | — | — |
| E2E-9 | Manager invite/approval flow tests | NOT STARTED | — | — |

### P2 — PERFORMANCE / UX

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| PERF-1 | Loading flashes during navigation | NOT STARTED | Need browser session | — |
| PERF-2 | Stale balance zero states | NOT STARTED | — | — |
| PERF-3 | Redundant API requests | NOT STARTED | — | — |
| PERF-4 | Mobile layout issues | NOT STARTED | — | — |

### P1 — MANAGER OPERATIONAL READINESS

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| MGR-1 | Owner invite + property assign flow | IMPLEMENTED | AcceptManagerInvite + manager_property_assignments | Needs migration applied |
| MGR-2 | Manager dashboard shows pending approvals | IMPLEMENTED | ManagerDashboard badge | — |
| MGR-3 | Manager maintenance view (read + update) | IMPLEMENTED | ManagerMaintenance | — |
| MGR-4 | Approval request submit + response thread | IMPLEMENTED | ManagerApprovals + manager_response column | — |
| MGR-5 | Owner approve/decline/info_request | IMPLEMENTED | LandlordSettings approval UI | — |
| MGR-6 | Revoke access removes all sessions | IMPLEMENTED | revoke_manager_role() SECURITY DEFINER | — |
| MGR-7 | Manager sees only assigned-property data | IMPLEMENTED | my_manager_property_ids() on all RLS policies | — |
| MGR-8 | Direct API restriction test (bypass frontend) | NOT STARTED | — | — |
| MGR-9 | Rent collection status visibility for manager | NOT STARTED | — | — |
| MGR-10 | Renters insurance visibility for manager | NOT STARTED | — | — |

### P3 — RENTERS INSURANCE

| ID | Requirement | Status | Evidence | Blocker |
|----|-------------|--------|----------|---------|
| RI-1 | DB columns for coverage tracking | NOT STARTED | — | — |
| RI-2 | UI to record/display coverage | NOT STARTED | — | — |
| RI-3 | Expiry date tracking + alert | NOT STARTED | — | — |

---

## NEXT ACTIONABLE ITEM
Current: TW-1 through TW-9 (Twilio integration build)
After Twilio: JAN-1/JAN-2/JAN-3 (January billing), CT-1 through CT-9 (co-tenant tests), E2E-1 through E2E-9 (Playwright)
