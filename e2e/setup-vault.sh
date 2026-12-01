#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${VAULT_URL:?VAULT_URL not set}"
: "${VAULT_TOKEN:?VAULT_TOKEN not set}"
MOUNT="${TENANT_MOUNT:-secret}"
PREFIX="${TENANT_PREFIX:-tenants}"

vault_cmd() { VAULT_ADDR="$VAULT_ADDR" VAULT_TOKEN="$VAULT_TOKEN" vault "$@"; }

command -v vault >/dev/null || fail "vault CLI not found"

# Idempotent kv-v2 mount.
if ! vault_cmd secrets list -format=json | jq -e --arg m "${MOUNT}/" '.[$m]' >/dev/null; then
  vault_cmd secrets enable -path="$MOUNT" kv-v2 >/dev/null
  ok "Enabled kv-v2 at ${MOUNT}/"
else
  ok "kv-v2 at ${MOUNT}/ already enabled"
fi

echo $(vault_cmd secrets list -format=json)

# Read policy the platform and ESO both need.
# read  → tenant record contents (ESO extract)
# list  → walk tenants/<userId>/ (TF two-pass listing)
vault_cmd policy write opentenant-e2e - >/dev/null <<EOF
path "${MOUNT}/data/${PREFIX}/*"   { capabilities = ["read", "list"] }
path "${MOUNT}/metadata/${PREFIX}/*" { capabilities = ["read", "list"] }
EOF
ok "policy opentenant-e2e written"