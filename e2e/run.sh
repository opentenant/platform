#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Required env
: "${PLATFORM_URL:?}"
: "${SUPABASE_URL:?}"
: "${SUPABASE_ANON_KEY:?}"
: "${SUPABASE_SERVICE_KEY:?}"
: "${VAULT_URL:?}"
: "${VAULT_TOKEN:?}"
# ESO lives inside kind and reaches Vault over the kind→host bridge.
: "${VAULT_URL_CLUSTER:=http://host.docker.internal:8200}"

export VAULT_URL_CLUSTER

echo "▶  setup-kind"
"$SCRIPT_DIR/setup-kind.sh"

echo "▶  setup-vault"
"$SCRIPT_DIR/setup-vault.sh"

echo "▶  obtaining JWT"
JWT=$("$SCRIPT_DIR/get-jwt.sh")
export JWT

echo "▶  tenant e2e"
"$SCRIPT_DIR/tenant.sh"

echo "✅ opentenant e2e passed"