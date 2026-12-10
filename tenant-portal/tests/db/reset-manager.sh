#!/usr/bin/env bash
# Rebuilds the throwaway manager-workspace test database.
# Uses the existing base schema (a1–lease_financial_boundary) plus stub tables
# for the tables the manager migration references (messages, maintenance_requests,
# etc.) that only exist in production but not in the minimal test fixture.
#
# Usage:
#   tests/db/reset-manager.sh
#   PGPORT=5432 PGPASSWORD=<pw> tests/db/reset-manager.sh
#
# Defaults to the Docker container on port 55432; override with PGPORT=5432 for
# a native Postgres install.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGHOST=${PGHOST:-localhost}
export PGPORT=${PGPORT:-55432}
export PGUSER=${PGUSER:-postgres}
export PGPASSWORD=${PGPASSWORD:-postgres}
DB=${PGDATABASE:-modus_manager_test}

case "$PGHOST" in localhost|127.0.0.1) ;; *) echo "refusing non-local host $PGHOST"; exit 1;; esac

# Add PostgreSQL bin directory to PATH if supplied (handles Windows paths with spaces).
# Example: PG_BIN_DIR="/c/Program Files/PostgreSQL/17/bin" tests/db/reset-manager.sh
if [[ -n "${PG_BIN_DIR:-}" ]]; then
  export PATH="${PG_BIN_DIR}:$PATH"
fi
PSQL="psql"

"$PSQL" -d postgres -q -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"

P="$PSQL -d $DB -v ON_ERROR_STOP=1 -q"

$P -f tests/db/base_schema.sql

# Apply the financial foundation migrations that the manager migration depends on
for f in 20261103000000_a1_ledger_foundation \
          20261104000000_a2_receivables \
          20261104120000_a2_aging_stub \
          20261105000000_a3_financial_foundation \
          20261120000000_ach_idempotency_tokens \
          20261121000000_fix_idempotency_expiry \
          20261201000000_lease_financial_boundary; do
  $P -f "supabase/migrations/$f.sql" >/dev/null 2>"${TMPDIR:-/tmp}/mig.err" \
    || { echo "migration $f failed:"; cat "${TMPDIR:-/tmp}/mig.err"; exit 1; }
done

# Stub tables for messages, maintenance_requests, etc. (exist in production but
# not in any migration file — they predate the migration system).
$P -f tests/db/base_schema_manager_stubs.sql

# Manager workspace migrations
for f in 20261210000000_manager_workspace 20261210000001_manager_workspace_harden; do
  $P -f "supabase/migrations/$f.sql" >/dev/null 2>"${TMPDIR:-/tmp}/mig.err" \
    || { echo "migration $f failed:"; cat "${TMPDIR:-/tmp}/mig.err"; exit 1; }
done

echo "ok: $DB rebuilt (manager workspace schema)"
