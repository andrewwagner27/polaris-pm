#!/usr/bin/env bash
# Local only: the e2e stack (tests/db/e2e-up.sh) plus every later migration in production order, with Supabase stand-ins
# (extensions schema, supabase_migrations, manager stub tables). Then: psql ... -f tests/db/january-simulation.sql
# Three manager/maintenance migrations need production-only objects and are reported as FAIL; none touches money.
cd "$(dirname "$0")/../.."
export PGPASSWORD=postgres
STAGED=1 bash tests/db/e2e-up.sh >/dev/null 2>&1 || { echo "e2e-up failed"; exit 1; }
Q="psql -h localhost -p 55432 -U postgres -d modus_e2e -v ON_ERROR_STOP=1 -q"
$Q <<'SQL'
create schema if not exists extensions;
create or replace function extensions.gen_random_bytes(int) returns bytea language sql as $$ select public.gen_random_bytes($1) $$;
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text primary key, name text, statements text[]);
alter table public.landlords add column if not exists auth_user_id uuid;
SQL
tr -d "\r" < tests/db/base_schema_manager_stubs.sql | psql -h localhost -p 55432 -U postgres -d modus_e2e -q 2>&1 | grep ERROR | cut -c1-120 | sed "s/^/stub: /"
$Q <<'SQL'
drop function if exists public.is_staff() cascade;
SQL
for m in $(cat tests/db/full-chain.txt); do
  if out=$(tr -d '\r' < supabase/migrations/$m.sql | $Q 2>&1); then echo "ok   $m"; else echo "FAIL $m: $(echo "$out" | grep -m1 ERROR | cut -c1-200)"; fi
done
