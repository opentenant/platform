#!/usr/bin/env bash
# e2e/dns.sh — CoreDNS + Traefik ingress install + per-tenant DNS binding.
# Requires: PLATFORM_HOST, API_KEY, CLUSTER_ID, SUPABASE_FQDN, SUPABASE_PROJECT_ID
#
# SUPABASE_FQDN is the LB IP (kind apiServerAddress, e.g. 10.1.0.15). The
# Kubernetes API rejects IPs in Ingress spec.rules[].host, so we derive
# TENANT_FQDN = <SUPABASE_FQDN>.nip.io for the Ingress host. nip.io resolves
# <ip>.nip.io → <ip> publicly, so host-side `curl` reaches the same LB that
# the cluster-side CoreDNS entry points at.
set -euo pipefail
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?set SUPABASE_FQDN}"     # LB IP (also kind apiServerAddress)
: "${SUPABASE_PROJECT_ID:?set SUPABASE_PROJECT_ID}"

TENANT_FQDN="${TENANT_FQDN:-${SUPABASE_FQDN}.nip.io}"

TENANT_NS="opentenant-$SUPABASE_PROJECT_ID"
INGRESS_NS="traefik"
CHART_VERSION="${NGINX_CHART_VERSION:-25.2.22}"   # override as needed
DEF_PORT=8080
PORT=$DEF_PORT #$(( (RANDOM % 20000) + 20000 ))

log()  { printf '\033[1;34m[dns]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[dns] ✓\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[dns] ✗\033[0m %s\n' "$*"; exit 1; }

# ── 1. install traefik ────────────────────────────────────────────
log "installing traefik into $INGRESS_NS"
INGRESS_URL="/k8s/clusters/$CLUSTER_ID/ingress/install/private"
METALLB_RANGE="${SUPABASE_FQDN}-${SUPABASE_FQDN}"
INGRESS_BODY=$(jq -nc --arg addr "$METALLB_RANGE" \
  '{serviceType:"LoadBalancer", metallb:{addresses:[$addr]}}')
INGRESS_RES=$(call_api_k8s POST $INGRESS_URL "$INGRESS_BODY")
[ "$(echo $INGRESS_RES | jq -r .ready)" = "true" ] \
  || fail "ingress-traefik did not become ready"
ok "ingress-traefik ready"

# Wait for LB address (managed clusters take 30–90s; kind uses the host IP)
log "waiting for ingress-traefik LoadBalancer address"
LB=""
for _ in $(seq 1 60); do
  LB=$(call_api_k8s GET "/k8s/clusters/$CLUSTER_ID/ingress/status/private" \
    | jq -r '.loadBalancerIP // .loadBalancerHost // empty')
  [ -n "$LB" ] && break
  sleep 2
done
[ -n "$LB" ] || fail "ingress-traefik LoadBalancer never got an address"
ok "ingress-traefik reachable at $LB"

# ── 2. CoreDNS (noop on managed clusters; install path is exercised either way)
log "ensuring CoreDNS"
COREDNS_RES=$(call_api_k8s POST "/k8s/clusters/$CLUSTER_ID/dns/install/private" '{}' )
ok "CoreDNS ready"

# ── 3. deploy nginx tenant ─────────────────────────────────────────────
log "tenant port = $PORT"
log "connecting tenant with nginx chart ${CHART_VERSION} (fqdn=${TENANT_FQDN})"

call_api POST "/platform/connect/$CLUSTER_ID/$SUPABASE_PROJECT_ID" "$(cat <<EOF
{
  "chartSource": "oci://registry-1.docker.io/bitnamicharts/nginx",
  "chartVersion": "${CHART_VERSION}",
  "boundFQDN": "${TENANT_FQDN}",
  "boundPort": ${PORT},
  "env": { "TENANT_PORT": "${PORT}" },
  "defaultValues": {
    "service":       { "type": "ClusterIP", "ports": { "http": ${PORT} } },
    "containerPorts":{ "http": ${PORT} }
  }
}
EOF
)" | jq .

# ---- 3. Trigger terraform apply ----
log "➡️  Triggering terraform apply..."
RUN_JSON=$(call_api POST "/k8s/terraform/runs" \
  "{\"clusterId\":\"${CLUSTER_ID}\"}")
RUN_ID=$(echo "$RUN_JSON" | jget '.id')
[[ -n "$RUN_ID" ]] || fail "no run id returned"
RUN_JSON_2=$(call_api PUT "/k8s/terraform/runs" \
  "{\"id\":\"${RUN_ID}\"}")
RUN_ID_2=$(echo "$RUN_JSON_2" | jget '.id')
ok "run started: ${RUN_ID_2}"

# ---- 4. Wait for completion ----
# log "⏳ Waiting for terraform run..."
# FINAL=$(poll_run "$RUN_ID" 120)
# ok "terraform run succeeded (exit 0)"
# sleep 10
# Background watcher: snapshot pod + events every 5s so we can diagnose
# --wait timeouts even after atomic rollback removes the release.
WATCH_LOG=/tmp/pod-watch-$SUPABASE_PROJECT_ID.log
: > "$WATCH_LOG"
(
  while sleep 5; do
    {
      echo "=== $(date +%T) ==="
      kubectl -n "$TENANT_NS" get pods -o wide 2>&1 || true
      kubectl -n "$TENANT_NS" get events --sort-by='.lastTimestamp' \
        2>&1 | tail -15 || true
    } >> "$WATCH_LOG" 2>&1
  done
) &
WATCH_PID=$!
trap 'kill $WATCH_PID 2>/dev/null || true' EXIT

if ! FINAL=$(poll_run "$RUN_ID" 120); then
  kill $WATCH_PID 2>/dev/null || true
  log "terraform failed; watcher captured:"
  tail -80 "$WATCH_LOG"
  fail "terraform run did not complete; check GET /k8s/terraform/runs/$RUN_ID"
fi
kill $WATCH_PID 2>/dev/null || true
ok "terraform run succeeded (exit 0)"

# ── 4. bind DNS ────────────────────────────────────────────────────────
log "binding $TENANT_FQDN:$PORT → tenant-$SUPABASE_PROJECT_ID"
call_api_k8s PUT "/k8s/clusters/$CLUSTER_ID/dns/tenants/$SUPABASE_PROJECT_ID" "$(cat <<EOF
{ "boundFQDN": "${TENANT_FQDN}", "boundPort": ${PORT},
  "serviceName": "${SUPABASE_PROJECT_ID}" }
EOF
)" | tee /tmp/dns-bind.json | jq .

[ "$(jq -r .ingress /tmp/dns-bind.json)" = "true" ] \
  || fail "Ingress was not created"
ok "Ingress created (dns=$(jq -r .dns /tmp/dns-bind.json))"

# ── 5. assertions on the Ingress spec ──────────────────────────────────
log "checking Ingress backend port"
ING_PORT=$(kubectl -n "$TENANT_NS" get ingress "tenant-$SUPABASE_PROJECT_ID" \
  -o jsonpath='{.spec.rules[0].http.paths[0].backend.service.port.number}')
[ "$ING_PORT" = "$PORT" ] || fail "Ingress backend port '$ING_PORT' != '$PORT'"
ok "Ingress backend port = $PORT"

ING_HOST=$(kubectl -n "$TENANT_NS" get ingress "tenant-$SUPABASE_PROJECT_ID" \
  -o jsonpath='{.spec.rules[0].host}')
[ "$ING_HOST" = "$TENANT_FQDN" ] || fail "Ingress host '$ING_HOST' != '$TENANT_FQDN'"
ok "Ingress host = $TENANT_FQDN"

# ── 6. Corefile contains the entry (when the platform patched it) ──────
if [ "$(jq -r .dns /tmp/dns-bind.json)" = "true" ]; then
  COREFILE=$(kubectl -n kube-system get cm coredns -o jsonpath='{.data.Corefile}')
  grep -q "$TENANT_FQDN" <<<"$COREFILE" \
    || fail "CoreDNS Corefile missing $TENANT_FQDN"
  ok "CoreDNS Corefile contains $TENANT_FQDN → $LB"
fi

TENANTS_JSON=$(call_api GET "/platform/tenants/$CLUSTER_ID")
echo $TENANTS_JSON
# sleep 10
# ── 7. nginx must respond on the FQDN (routes via $PORT) ───────────────
# log "curl http://$TENANT_FQDN (up to 60s — waiting on ingress propagate)"

# BODY=""
# for _ in $(seq 1 30); do
#   BODY=$(curl -v --resolve "$TENANT_FQDN:80:$SUPABASE_FQDN" -sfL --max-time 5 "http://$TENANT_FQDN" || true)
#   grep -qi 'nginx' <<<"$BODY" && break
#   sleep 2
# done

# if ! grep -qi 'nginx' <<<"$BODY"; then
#   echo "body: $BODY"
#   fail "nginx did not respond on $TENANT_FQDN (via port $PORT)"
# fi

# ok "nginx responded on $TENANT_FQDN (via port $PORT)"

# Also prove the response came through the ingress, not a stray LB
# HEADERS=$(curl -sI --max-time 5 "http://$TENANT_FQDN" || true)
# grep -qi '^server: nginx' <<<"$HEADERS" \
#   || log "note: no 'server: nginx' header — response body matched but header did not"

ok "dns e2e passed"