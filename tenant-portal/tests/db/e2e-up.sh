#!/usr/bin/env bash
# Local-only e2e stack for tests/db/cotenant-signup.e2e.mjs: Postgres (docker "modusdb" on :55432), a real
# Supabase Auth server (GoTrue, :9999) and PostgREST (:3301) on database modus_e2e, rebuilt from the base
# schema + repo migrations + production tenant rules + a synthetic co-tenant fixture. Never point at production.
# STAGED=0 skips the two STAGED_20261203 migrations.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGHOST=localhost PGPORT=${PGPORT:-55432} PGUSER=postgres PGPASSWORD=${PGPASSWORD:-postgres}
SECRET=${E2E_JWT_SECRET:-local-test-secret-local-test-secret-0123}
P="psql -v ON_ERROR_STOP=1 -q"
docker rm -f gotrue pgrst-e2e >/dev/null 2>&1 || true
$P -d postgres -c "DROP DATABASE IF EXISTS modus_e2e WITH (FORCE)" -c "CREATE DATABASE modus_e2e"
$P -d postgres -c "DO \$\$ BEGIN CREATE ROLE supabase_auth_admin LOGIN PASSWORD 'authadmin' NOINHERIT CREATEROLE; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" \
  -c "DO \$\$ BEGIN CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" \
  -c "DO \$\$ BEGIN CREATE ROLE authenticator LOGIN PASSWORD 'auth' NOINHERIT; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;" \
  -c "GRANT anon, authenticated, service_role TO authenticator"
$P -d modus_e2e -c "CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin; GRANT CREATE ON DATABASE modus_e2e TO supabase_auth_admin; ALTER ROLE supabase_auth_admin SET search_path = auth;"
docker run -d --name gotrue --network host \
  -e GOTRUE_API_HOST=127.0.0.1 -e PORT=9999 -e API_EXTERNAL_URL=http://127.0.0.1:54321/auth/v1 \
  -e GOTRUE_DB_DRIVER=postgres -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:authadmin@127.0.0.1:${PGPORT}/modus_e2e?search_path=auth&sslmode=disable" \
  -e GOTRUE_SITE_URL=http://localhost:5173 -e "GOTRUE_URI_ALLOW_LIST=http://localhost:5173/**" \
  -e GOTRUE_JWT_SECRET=$SECRET -e GOTRUE_JWT_EXP=3600 -e GOTRUE_JWT_AUD=authenticated \
  -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_ADMIN_ROLES=service_role \
  -e GOTRUE_DISABLE_SIGNUP=false -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=false \
  -e GOTRUE_SMTP_HOST=127.0.0.1 -e GOTRUE_SMTP_PORT=2500 -e GOTRUE_SMTP_ADMIN_EMAIL=noreply@test.invalid \
  -e GOTRUE_PASSWORD_MIN_LENGTH=8 supabase/gotrue:v2.164.0 >/dev/null
for i in $(seq 1 30); do curl -s 127.0.0.1:9999/health | grep -q GoTrue && break; sleep 1; done
for f in tests/db/base_schema.sql; do $P -d modus_e2e -f $f >/dev/null; done
MIGS="20261103000000_a1_ledger_foundation 20261104000000_a2_receivables 20261104120000_a2_aging_stub 20261105000000_a3_financial_foundation
      20261120000000_ach_idempotency_tokens 20261121000000_fix_idempotency_expiry 20261201000000_lease_financial_boundary 20261204000000_fix_14day_pending_window"
[ "${STAGED:-1}" = 1 ] && MIGS="$MIGS STAGED_20261203000000_co_tenant_ledger_receipts STAGED_20261203000100_acquire_payment_token_fix"
for f in $MIGS; do $P -d modus_e2e -f "supabase/migrations/$f.sql" >/dev/null; done
$P -d modus_e2e -f tests/db/tenant_auth_layer.sql >/dev/null
$P -d modus_e2e -f supabase/migrations/20261117000000_vendor_credentials_private.sql >/dev/null
for f in ${E2E_EXTRA:-}; do $P -d modus_e2e -f "supabase/migrations/$f.sql" >/dev/null; done
$P -d modus_e2e -f tests/db/cotenant_fixture.sql >/dev/null
docker run -d --name pgrst-e2e --network host -e PGRST_SERVER_PORT=3301 \
  -e PGRST_DB_URI=postgres://authenticator:auth@localhost:${PGPORT}/modus_e2e -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET=$SECRET postgrest/postgrest:v12.2.3 >/dev/null
for i in $(seq 1 20); do curl -s -o /dev/null -w "%{http_code}" localhost:3301/units 2>/dev/null | grep -q 200 && break; sleep 1; done
echo "ok: auth :9999, rest :3301, db modus_e2e"
