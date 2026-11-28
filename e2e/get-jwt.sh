#!/bin/bash
set -e
# Creates (idempotently) the e2e user and signs in. Prints the JWT to stdout.

: "${SUPABASE_URL:?SUPABASE_URL not set}"
: "${SUPABASE_ANON_KEY:?SUPABASE_ANON_KEY not set}"
: "${SUPABASE_SERVICE_KEY:?SUPABASE_SERVICE_KEY not set}"

EMAIL="${E2E_EMAIL:-e2e@opentenant.test}"
PASSWORD="${E2E_PASSWORD:-e2e-password-do-not-use-in-prod}"

# Create user if missing (idempotent — Supabase returns 422 on duplicate).
curl -sS -o /dev/null -X POST "${SUPABASE_URL}/auth/v1/admin/users" \
  -H "apikey: ${SUPABASE_SERVICE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_SERVICE_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\",\"email_confirm\":true}" \
  || true

# Sign in.
TOKEN=$(curl -sS -X POST "${SUPABASE_URL}/auth/v1/token?grant_type=password" \
  -H "apikey: ${SUPABASE_ANON_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}" \
  | jq -r '.access_token // empty')

[[ -n "$TOKEN" && "$TOKEN" != "null" ]] || {
  echo "failed to obtain JWT for ${EMAIL}" >&2
  exit 1
}
echo "$TOKEN"