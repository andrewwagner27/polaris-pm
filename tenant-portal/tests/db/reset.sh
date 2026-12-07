#!/usr/bin/env bash
# Rebuilds the throwaway local test database from the reconstructed base schema
# plus the repo's real migrations. Usage: tests/db/reset.sh  (needs a local Postgres;
# defaults to the docker container on port 55432). Never point this at production.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGHOST=${PGHOST:-localhost} PGPORT=${PGPORT:-55432} PGUSER=${PGUSER:-postgres} PGPASSWORD=${PGPASSWORD:-postgres}
DB=${PGDATABASE:-modus_test}
case "$PGHOST" in localhost|127.0.0.1) ;; *) echo "refusing non-local host $PGHOST"; exit 1;; esac
psql -d postgres -q -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
P="psql -d $DB -v ON_ERROR_STOP=1 -q"
$P -f tests/db/base_schema.sql
for f in 20261103000000_a1_ledger_foundation 20261104000000_a2_receivables 20261104120000_a2_aging_stub 20261105000000_a3_financial_foundation \
         20261120000000_ach_idempotency_tokens 20261121000000_fix_idempotency_expiry \
         20261201000000_lease_financial_boundary 20261204000000_fix_14day_pending_window ${EXTRA_MIGRATIONS:-}; do
  $P -f "supabase/migrations/$f.sql" >/dev/null 2>"${TMPDIR:-/tmp}/mig.err" || { echo "migration $f failed:"; grep ERROR "${TMPDIR:-/tmp}/mig.err"; exit 1; }
done
echo "ok: $DB rebuilt"
