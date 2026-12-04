#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?SUPABASE_FQDN not set (needed for kind apiServerAddress)}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
CPK_VERSION="${CPK_VERSION:-v0.7.0}"
CPK_CONTAINER="${CPK_CONTAINER:-cloud-provider-kind}"
CPK_IMAGE="${CPK_IMAGE:-registry.k8s.io/cloud-provider-kind/cloud-controller-manager:${CPK_VERSION}}"
CPK_LOG="${CPK_LOG:-/tmp/cloud-provider-kind.log}"

# ── Prerequisites ──────────────────────────────────────────────────────
command -v kind     >/dev/null || fail "kind not found (https://kind.sigs.k8s.io/)"
command -v kubectl  >/dev/null || fail "kubectl not found"
command -v docker   >/dev/null || fail "docker not found (cloud-provider-kind needs it)"

if ! docker info >/dev/null 2>&1; then
  fail "cannot talk to the Docker daemon. Add \$USER to the 'docker' group and start a new shell, or run this script with sudo."
fi

# SUPABASE_FQDN must resolve from this host: kind publishes the API server on it
# and cloud-provider-kind (--network host) resolves it through the host's DNS.
if ! getent hosts "$SUPABASE_FQDN" >/dev/null 2>&1; then
  fail "SUPABASE_FQDN (${SUPABASE_FQDN}) does not resolve from this host. Add it to /etc/hosts (e.g. '127.0.0.1 ${SUPABASE_FQDN}') or fix DNS."
fi
log "SUPABASE_FQDN ${SUPABASE_FQDN} → $(getent hosts "$SUPABASE_FQDN" | awk '{print $1}')"

# ── kind cluster ───────────────────────────────────────────────────────
if kind get clusters 2>/dev/null | grep -qx "$KIND_CLUSTER"; then
  log "kind cluster ${KIND_CLUSTER} already exists"
else
  log "Creating kind cluster ${KIND_CLUSTER}..."
  cat <<EOF | kind create cluster --name "$KIND_CLUSTER" --config=-
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
networking:
  apiServerAddress: "${SUPABASE_FQDN}"
  apiServerPort: 6443
EOF
fi
ok "kind cluster ready"

KUBECTL="kubectl --context kind-${KIND_CLUSTER}"
$KUBECTL cluster-info >/dev/null
ok "kubectl context works"

# ── cloud-provider-kind (Docker image, host network) ───────────────────

STARTED_CPK=0
if docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
  log "cloud-provider-kind already running as container ${CPK_CONTAINER}"
else
  docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true

  log "Pulling ${CPK_IMAGE}…"
  docker pull "$CPK_IMAGE" || fail "docker pull failed: ${CPK_IMAGE}"

  log "Starting cloud-provider-kind container (host network)…"
  docker run -d \
    --name "$CPK_CONTAINER" \
    --network host \
    -v /var/run/docker.sock:/var/run/docker.sock \
    "$CPK_IMAGE" \
    >/dev/null || fail "docker run failed for ${CPK_IMAGE}"

  STARTED_CPK=1
fi

cleanup_cpk() {
  if [ "$STARTED_CPK" = 1 ]; then
    docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup_cpk EXIT

# ── smoke: a LoadBalancer Service must get an EXTERNAL-IP ──────────────
log "Verifying LoadBalancer provisioning…"

$KUBECTL -n default apply -f - >/dev/null <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: cpk-smoke
  labels: { app: cpk-smoke }
spec:
  containers:
    - name: pause
      image: registry.k8s.io/pause:3.9
      ports:
        - containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: cpk-smoke
spec:
  type: LoadBalancer
  selector: { app: cpk-smoke }
  ports:
    - port: 80
      targetPort: 80
EOF

lb_ip=""
cpk_died=""
for _ in $(seq 1 90); do
  if ! docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
    cpk_died="1"; break
  fi
  lb_ip="$($KUBECTL -n default get svc cpk-smoke \
    -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || true)"
  [ -n "$lb_ip" ] && break
  lb_host="$($KUBECTL -n default get svc cpk-smoke \
    -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"
  [ -n "$lb_host" ] && { lb_ip="$lb_host"; break; }
  sleep 1
done

if [ "$STARTED_CPK" = 1 ]; then
  docker logs "$CPK_CONTAINER" >"$CPK_LOG" 2>&1 || true
fi

$KUBECTL -n default delete pod cpk-smoke --ignore-not-found >/dev/null 2>&1 || true
$KUBECTL -n default delete svc cpk-smoke --ignore-not-found >/dev/null 2>&1 || true

if [ -n "$cpk_died" ]; then
  echo "---- cloud-provider-kind log ----" >&2
  cat "$CPK_LOG" >&2 || true
  fail "cloud-provider-kind container exited during the smoke test"
fi

if [ -z "$lb_ip" ]; then
  echo "---- cloud-provider-kind log ----" >&2
  cat "$CPK_LOG" >&2 || true
  fail "smoke LoadBalancer never got an EXTERNAL-IP within 90s (see ${CPK_LOG})"
fi

ok "LoadBalancer provisioning works (smoke got ${lb_ip})"

# ── tell the operator what to expect ───────────────────────────────────
# cloud-provider-kind on Linux publishes envoy on 127.0.0.1 and reports the
# LB IP as 127.0.0.1. For `curl http://${SUPABASE_FQDN}` in dns.sh to hit
# that LB, SUPABASE_FQDN must resolve to 127.0.0.1 (loopback) on this host.
# That is the normal setup for a local e2e. If your SUPABASE_FQDN resolves to
# a public IP, envoy won't be reachable there unless you also bind it to that
# IP (CPK has no flag for this today).
resolved="$(getent hosts "$SUPABASE_FQDN" | awk '{print $1}')"
if [ "$resolved" = "127.0.0.1" ] || [ "$resolved" = "::1" ]; then
  ok "SUPABASE_FQDN resolves to loopback — the e2e curl will hit the LB"
else
  log "note: SUPABASE_FQDN resolves to ${resolved}; cloud-provider-kind reports" \
      "the LB IP as 127.0.0.1, so 'curl http://${SUPABASE_FQDN}' will only" \
      "work if envoy also listens on ${resolved}. For local e2e, map" \
      "'127.0.0.1 ${SUPABASE_FQDN}' in /etc/hosts."
fi

log "setup-kind complete: kind=${KIND_CLUSTER} cpk=container ${CPK_CONTAINER} (log: ${CPK_LOG})"