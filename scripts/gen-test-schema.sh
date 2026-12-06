#!/usr/bin/env bash
# Gera src/lite/__tests__/fixtures/schema-v3.sql (B-097) a partir do schema real
# do banco só-schema nox_prodclone, pós-processado para o PGlite.
# Lê host/porta/usuário/senha do DATABASE_URL de .env.local sem imprimir a senha.
set -euo pipefail

ENV_FILE="${ENV_FILE:-$HOME/nox-claude/repos/project-nox-manga/.env.local}"
SRC_DB="${SRC_DB:-nox_prodclone}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/src/lite/__tests__/fixtures/schema-v3.sql"

url="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
rest="${url#*://}"; userpass="${rest%%@*}"; hostdb="${rest#*@}"
export PGUSER="${userpass%%:*}" PGPASSWORD="${userpass#*:}"
hostport="${hostdb%%/*}"
export PGHOST="${hostport%%:*}" PGPORT="${hostport#*:}"

raw="$(mktemp)"
trap 'rm -f "$raw"' EXIT
pg_dump --schema-only --no-owner --no-privileges -n public -d "$SRC_DB" > "$raw"

{
  echo "-- Gerado por scripts/gen-test-schema.sh a partir de $SRC_DB. Não editar à mão."
  # Papéis citados nas policies RLS (o PGlite não tem papéis de produção).
  echo "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nox_app') THEN CREATE ROLE nox_app; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='notification_email_relay') THEN CREATE ROLE notification_email_relay; END IF; END \$\$;"
  # Stub do schema auth (Supabase): FKs para auth.users e policies usam auth.uid().
  echo "CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY); CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS \$\$ SELECT NULL::uuid \$\$;"
  # check_function_bodies=false: corpos de função SQL referenciam tabelas criadas depois.
  echo "SET check_function_bodies = false;"
  sed -E \
    -e '/^\\(un)?restrict /d' \
    -e '/^SET /d' \
    -e '/^SELECT pg_catalog\.set_config/d' \
    -e '/^CREATE SCHEMA public;/d' \
    -e '/^COMMENT ON SCHEMA public/d' \
    -e '/^CREATE EXTENSION|^COMMENT ON EXTENSION/d' \
    -e '/^(CREATE|ALTER) PUBLICATION|^(CREATE|ALTER) SUBSCRIPTION/d' \
    -e '/^ALTER .* OWNER TO /d' \
    -e 's/ CONCURRENTLY//g' \
    -e 's/USING lsm/USING btree/g' \
    -e '/CREATE INDEX .* USING gin \(.* public\.gin_trgm_ops\)/d' \
    "$raw"
} > "$OUT"
echo "gerado: $OUT ($(wc -l < "$OUT") linhas)"
