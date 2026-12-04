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

# ── cloud-provider-kind (Docker image) ─────────────────────────────────
# kind has no cloud-controller-manager, so Services of type LoadBalancer
# never get an EXTERNAL-IP and `helm upgrade --install ingress-nginx … --wait`
# times out with "context deadline exceeded". cloud-provider-kind fixes this.
#
# The project does not publish pre-built binaries on GitHub releases for all
# versions; the documented install paths are `go install`, Homebrew, and the
# Docker image. We use the Docker image: deterministic, no Go/brew on the
# runner, and it's what the project's own compose.yaml uses.
# https://github.com/kubernetes-sigs/cloud-provider-kind#running-via-docker-image

STARTED_CPK=0
if docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
  log "cloud-provider-kind already running as container ${CPK_CONTAINER}"
else
  docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true

  log "Pulling ${CPK_IMAGE}…"
  docker pull "$CPK_IMAGE" || fail "docker pull failed: ${CPK_IMAGE}"

  log "Starting cloud-provider-kind container…"
  # --network kind: reach the kind node containers by name.
  # /var/run/docker.sock: lets CPK create the backing LB containers.
  docker run -d \
    --name "$CPK_CONTAINER" \
    --network kind \
    -v /var/run/docker.sock:/var/run/docker.sock \
    "$CPK_IMAGE" \
    >/dev/null || fail "docker run failed for ${CPK_IMAGE}"

  STARTED_CPK=1
fi

# Only tear down what we started — a caller may have brought its own.
cleanup_cpk() {
  if [ "$STARTED_CPK" = 1 ]; then
    docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup_cpk EXIT

# ── smoke: a LoadBalancer Service must get an EXTERNAL-IP ──────────────
# This is the real readiness signal. If this works, CPK is wired up; if it
# doesn't, the e2e would otherwise stall for 10 minutes inside
# `helm upgrade --install ingress-nginx … --wait`. Fail here instead.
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

# Always capture the log before teardown, so CI has something to inspect.
if [ "$STARTED_CPK" = 1 ]; then
  docker logs "$CPK_CONTAINER" >"$CPK_LOG" 2>&1 || true
fi

$KUBECTL -n default delete pod   cpk-smoke --ignore-not-found >/dev/null 2>&1 || true
$KUBECTL -n default delete svc   cpk-smoke --ignore-not-found >/dev/null 2>&1 || true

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
log "setup-kind complete: kind=${KIND_CLUSTER} cpk=container ${CPK_CONTAINER} (log: ${CPK_LOG})"