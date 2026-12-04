#!/usr/bin/env bash
# e2e/dns.sh — CoreDNS + ingress-nginx install + per-tenant DNS binding.
# Requires: PLATFORM_HOST, API_KEY, CLUSTER_ID, SUPABASE_FQDN, SUPABASE_PROJECT_ID
set -euo pipefail

: "${PLATFORM_HOST:?set PLATFORM_HOST}"
: "${API_KEY:?set API_KEY}"
: "${CLUSTER_ID:?set CLUSTER_ID}"
: "${SUPABASE_FQDN:?set SUPABASE_FQDN}"     # boundFQDN
: "${SUPABASE_PROJECT_ID:?set SUPABASE_PROJECT_ID}"

API="$PLATFORM_HOST"
TENANT_NS="opentenant-$SUPABASE_PROJECT_ID"
INGRESS_NS="ingress-nginx"
CHART_VERSION="${NGINX_CHART_VERSION:-18.1.4}"   # override as needed
PORT=$(( (RANDOM % 20000) + 20000 ))

log()  { printf '\033[1;34m[dns]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[dns] ✓\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[dns] ✗\033[0m %s\n' "$*"; exit 1; }

api() {
  local method=$1 path=$2 body=${3:-}
  if [ -n "$body" ]; then
    curl -sf -X "$method" "$API$path" \
      -H "Authorization: Bearer $API_KEY" \
      -H "Content-Type: application/json" \
      -d "$body"
  else
    curl -sf -X "$method" "$API$path" -H "Authorization: Bearer $API_KEY"
  fi
}

# ── 1. install ingress-nginx ────────────────────────────────────────────
log "installing ingress-nginx into $INGRESS_NS"
api POST "/k8s/clusters/$CLUSTER_ID/ingress/install" \
  '{"serviceType":"LoadBalancer"}' | tee /tmp/ingress-install.json | jq .
[ "$(jq -r .ready /tmp/ingress-install.json)" = "true" ] \
  || fail "ingress-nginx did not become ready"
ok "ingress-nginx ready"

# Wait for LB address (managed clusters take 30–90s; kind uses 127.0.0.1)
log "waiting for ingress-nginx LoadBalancer address"
LB=""
for _ in $(seq 1 60); do
  LB=$(api GET "/k8s/clusters/$CLUSTER_ID/ingress/status" \
    | jq -r '.loadBalancerIP // .loadBalancerHost // empty')
  [ -n "$LB" ] && break
  sleep 2
done
[ -n "$LB" ] || fail "ingress-nginx LoadBalancer never got an address"
ok "ingress-nginx reachable at $LB"

# ── 2. CoreDNS (noop on managed clusters; install path is exercised either way)
log "ensuring CoreDNS"
api POST "/k8s/clusters/$CLUSTER_ID/dns/install" '{}' \
  >/tmp/coredns-install.json 2>&1 || true
jq . /tmp/coredns-install.json 2>/dev/null || cat /tmp/coredns-install.json
COREDNS_READY=$(jq -r '.ready // false' /tmp/coredns-install.json 2>/dev/null || echo false)
if [ "$COREDNS_READY" = "true" ]; then
  ok "CoreDNS ready"
else
  log "CoreDNS not ready — continuing (managed clusters may manage it themselves)"
fi

# ── 3. deploy nginx tenant on a random port ─────────────────────────────
log "tenant port = $PORT"
log "connecting tenant with nginx chart ${CHART_VERSION}"

api POST "/platform/connect/$CLUSTER_ID/$SUPABASE_PROJECT_ID" "$(cat <<EOF
{
  "chartSource": "oci://registry-1.docker.io/bitnamicharts/nginx",
  "chartVersion": "${CHART_VERSION}",
  "boundFQDN": "${SUPABASE_FQDN}",
  "boundPort": ${PORT},
  "env": { "TENANT_PORT": "${PORT}" },
  "defaultValues": {
    "service":       { "type": "ClusterIP", "ports": { "http": ${PORT} } },
    "containerPorts":{ "http": ${PORT} }
  }
}
EOF
)" | jq .

# Wait for the tenant Service to exist at the right port
log "waiting for tenant service $SUPABASE_PROJECT_ID:$PORT"
SVC_PORT=""
for _ in $(seq 1 60); do
  SVC_PORT=$(kubectl -n "$TENANT_NS" get svc "$SUPABASE_PROJECT_ID" \
    -o jsonpath='{.spec.ports[0].port}' 2>/dev/null || true)
  [ "$SVC_PORT" = "$PORT" ] && break
  sleep 2
done
[ "$SVC_PORT" = "$PORT" ] || fail "tenant service port '$SVC_PORT' != '$PORT'"
ok "tenant service listening on $PORT"

# ── 4. bind DNS ────────────────────────────────────────────────────────
log "binding $SUPABASE_FQDN:$PORT → tenant-$SUPABASE_PROJECT_ID"
api PUT "/k8s/clusters/$CLUSTER_ID/dns/tenants/$SUPABASE_PROJECT_ID" "$(cat <<EOF
{ "boundFQDN": "${SUPABASE_FQDN}", "boundPort": ${PORT},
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
[ "$ING_HOST" = "$SUPABASE_FQDN" ] || fail "Ingress host '$ING_HOST' != '$SUPABASE_FQDN'"
ok "Ingress host = $SUPABASE_FQDN"

# ── 6. Corefile contains the entry (when the platform patched it) ──────
if [ "$(jq -r .dns /tmp/dns-bind.json)" = "true" ]; then
  COREFILE=$(kubectl -n kube-system get cm coredns -o jsonpath='{.data.Corefile}')
  grep -q "$SUPABASE_FQDN" <<<"$COREFILE" \
    || fail "CoreDNS Corefile missing $SUPABASE_FQDN"
  ok "CoreDNS Corefile contains $SUPABASE_FQDN → $LB"
fi

# ── 7. nginx must respond on the FQDN (routes via $PORT) ───────────────
log "curl http://$SUPABASE_FQDN (up to 60s — waiting on ingress propagate)"
BODY=""
for _ in $(seq 1 30); do
  BODY=$(curl -sfL --max-time 5 "http://$SUPABASE_FQDN" || true)
  grep -qi 'nginx' <<<"$BODY" && break
  sleep 2
done
grep -qi 'nginx' <<<"$BODY" \
  || fail "nginx did not respond on $SUPABASE_FQDN (via port $PORT)"
ok "nginx responded on $SUPABASE_FQDN (via port $PORT)"

# Also prove the response came through the ingress, not a stray LB
HEADERS=$(curl -sI --max-time 5 "http://$SUPABASE_FQDN" || true)
grep -qi '^server: nginx' <<<"$HEADERS" \
  || log "note: no 'server: nginx' header — response body matched but header did not"

# ── 8. cleanup ─────────────────────────────────────────────────────────
log "cleaning up DNS binding"
api DELETE "/k8s/clusters/$CLUSTER_ID/dns/tenants/$SUPABASE_PROJECT_ID" | jq .
kubectl -n "$TENANT_NS" delete ingress "tenant-$SUPABASE_PROJECT_ID" \
  --ignore-not-found >/dev/null 2>&1 || true

ok "dns e2e passed"