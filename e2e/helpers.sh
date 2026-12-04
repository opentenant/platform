#!/bin/bash
# Sourced by every e2e script.

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
DEBUG=${DEBUG:-0}

log()  { echo -e "${YELLOW}$*${NC}"; }
ok()   { echo -e "${GREEN}✅ $*${NC}"; }
fail() { echo -e "${RED}❌ $*${NC}" >&2; exit 1; }

# call_api <METHOD> <PATH> [<json-body>]
# Uses $PLATFORM_URL and $JWT. Emits the response body on stdout, dies on non-2xx.
call_api() {
  local method="$1" path="$2" data="${3:-}"
  local url="${PLATFORM_URL}${path}"
  local body_file; body_file=$(mktemp)
  local code

  log "📡 ${method} ${url}" >&2

  if [[ -n "$data" ]]; then
    code=$(curl -sS -w "%{http_code}" -o "$body_file" -X "$method" \
      -H "Authorization: Bearer ${JWT}" \
      -H "Content-Type: application/json" \
      -d "$data" "$url")
  else
    code=$(curl -sS -w "%{http_code}" -o "$body_file" -X "$method" \
      -H "Authorization: Bearer ${JWT}" \
      -H "Content-Type: application/json" \
      "$url")
  fi

  [[ "$DEBUG" -eq 1 ]] && { echo -e "${YELLOW}🐞 HTTP ${code}:${NC}" >&2; cat "$body_file" >&2; echo >&2; }

  if [[ ! "$code" =~ ^2[0-9][0-9]$ ]]; then
    echo -e "${RED}❌ Request failed: ${method} ${path} → HTTP ${code}${NC}" >&2
    cat "$body_file" >&2
    rm -f "$body_file"
    exit 1
  fi

  cat "$body_file"; rm -f "$body_file"
}
call_api_k8s() {
  local method="$1" path="$2" data="${3:-}"
  local url="${PLATFORM_URL}${path}"
  local body_file; body_file=$(mktemp)
  local code

  log "📡 ${method} ${url}" >&2

  if [[ -n "$data" ]]; then
    code=$(curl -sS -w "%{http_code}" -o "$body_file" -X "$method" \
      -H "Authorization: Bearer ${APIKEY}" \
      -H "Content-Type: application/json" \
      -d "$data" "$url")
  else
    code=$(curl -sS -w "%{http_code}" -o "$body_file" -X "$method" \
      -H "Authorization: Bearer ${APIKEY}" \
      -H "Content-Type: application/json" \
      "$url")
  fi

  [[ "$DEBUG" -eq 1 ]] && { echo -e "${YELLOW}🐞 HTTP ${code}:${NC}" >&2; cat "$body_file" >&2; echo >&2; }

  if [[ ! "$code" =~ ^2[0-9][0-9]$ ]]; then
    echo -e "${RED}❌ Request failed: ${method} ${path} → HTTP ${code}${NC}" >&2
    cat "$body_file" >&2
    rm -f "$body_file"
    exit 1
  fi

  cat "$body_file"; rm -f "$body_file"
}

# Extract with jq, empty on failure.
jget() { jq -r "$1 // empty" 2>/dev/null; }

# poll_run <run-id> — waits for /k8s/terraform/runs/:id to leave 'running'.
# Emits the final run JSON on stdout.
poll_run() {
  local run_id="$1" max="${2:-60}" attempt=0 status
  while :; do
    attempt=$((attempt + 1))
    [[ $attempt -gt $max ]] && fail "terraform run ${run_id} timed out after ${max} polls"
    local resp; resp=$(call_api GET "/k8s/terraform/runs/${run_id}")
    status=$(echo "$resp" | jget '.status')
    log "  ⏳ poll ${attempt}: status=${status}"
    case "$status" in
      succeeded) echo "$resp"; return 0 ;;
      failed)    echo "$resp" >&2; fail "terraform run failed" ;;
      running)   sleep 3 ;;
      queue)   sleep 3 ;;
      created)   sleep 3 ;;
      *)         fail "unknown run status: ${status:-<empty>}" ;;
    esac
  done
}
# wait_for_platform [max_seconds]
# Polls ${PLATFORM_URL}/api until it answers 2xx.
wait_for_platform() {
  local max="${1:-60}" attempt=0
  [[ -n "${PLATFORM_URL:-}" ]] || fail "PLATFORM_URL not set"
  log "⏳ waiting for platform at ${PLATFORM_URL}"
  while ! curl -sf -o /dev/null "${PLATFORM_URL}/api" 2>/dev/null; do
    attempt=$((attempt + 1))
    [[ $attempt -gt $max ]] && fail "platform did not come up within ${max}s"
    sleep 1
  done
  ok "platform is up"
}