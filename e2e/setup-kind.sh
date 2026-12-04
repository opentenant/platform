#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?SUPABASE_FQDN not set (needed for kind apiServerAddress)}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
CPK_VERSION="${CPK_VERSION:-v0.7.0}"
CPK_CONTAINER="${CPK_CONTAINER:-cloud-provider-kind}"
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

kubectl --context "kind-${KIND_CLUSTER}" cluster-info >/dev/null
ok "kubectl context works"

# ── cloud-provider-kind (Docker image) ─────────────────────────────────
# kind has no cloud-controller-manager, so Services of type LoadBalancer
# never get an EXTERNAL-IP and `helm upgrade --install ingress-nginx … --wait`
# times out with "context deadline exceeded". cloud-provider-kind fixes this.
#
# The project does not publish pre-built binaries on GitHub releases for all
# versions; the documented install paths are `go install`, Homebrew, and the
# Docker image. We use the Docker image because it is deterministic and
# doesn't depend on Go or Homebrew being present on the runner.
# https://github.com/kubernetes-sigs/cloud-provider-kind#running-via-docker-image

CPK_IMAGE="${CPK_IMAGE:-registry.k8s.io/cloud-provider-kind/cloud-controller-manager:${CPK_VERSION}}"

if docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
  log "cloud-provider-kind already running as container ${CPK_CONTAINER}"
else
  # Remove a stopped container with the same name, if any.
  docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true

  log "Pulling ${CPK_IMAGE}…"
  docker pull "$CPK_IMAGE" || fail "docker pull failed: ${CPK_IMAGE}"

  log "Starting cloud-provider-kind container…"
  # --network kind lets it reach the kind node containers directly.
  # The Docker socket mount is what allows it to create LB containers.
  docker run -d \
    --name "$CPK_CONTAINER" \
    --network kind \
    -v /var/run/docker.sock:/var/run/docker.sock \
    "$CPK_IMAGE" \
    >/dev/null

  # Stream its logs to a file for the readiness check below.
  docker logs -f "$CPK_CONTAINER" >"$CPK_LOG" 2>&1 &
  CPK_LOG_PID=$!
  disown "$CPK_LOG_PID" 2>/dev/null || true

  # Kill the container on exit (but not if we reused an existing one).
  trap 'docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true; kill "$CPK_LOG_PID" 2>/dev/null || true' EXIT

  # Wait until it has discovered the kind cluster.
  ready=0
  for _ in $(seq 1 30); do
    if grep -qi "kind" "$CPK_LOG" 2>/dev/null; then
      ready=1; break
    fi
    if ! docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
      echo "---- cloud-provider-kind log ----" >&2
      cat "$CPK_LOG" >&2 || true
      fail "cloud-provider-kind container exited during startup"
    fi
    sleep 1
  done
  [ "$ready" = 1 ] || { cat "$CPK_LOG" >&2 || true; fail "cloud-provider-kind did not see a kind cluster within 30s"; }
  ok "cloud-provider-kind running (container ${CPK_CONTAINER})"
fi

# ── sanity: a throwaway LoadBalancer must get an IP ────────────────────
# This catches "kind is up, CPK is up, but they aren't talking" before the
# e2e wastes a 10-minute helm timeout on it.
log "Verifying LoadBalancer provisioning…"
kubectl --context "kind-${KIND_CLUSTER}" -n default apply -f - >/dev/null <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: cpk-smoke
spec:
  type: LoadBalancer
  selector:
    app: cpk-smoke   # matches nothing; pods aren't needed for LB provisioning
  ports:
    - port: 80
EOF

lb_ip=""
for _ in $(seq 1 60); do
  lb_ip="$(kubectl --context "kind-${KIND_CLUSTER}" -n default \
    get svc cpk-smoke -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || true)"
  [ -n "$lb_ip" ] && break
  lb_host="$(kubectl --context "kind-${KIND_CLUSTER}" -n default \
    get svc cpk-smoke -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"
  [ -n "$lb_host" ] && { lb_ip="$lb_host"; break; }
  sleep 1
done

kubectl --context "kind-${KIND_CLUSTER}" -n default delete svc cpk-smoke --ignore-not-found >/dev/null

if [ -z "$lb_ip" ]; then
  echo "---- cloud-provider-kind log ----" >&2
  cat "$CPK_LOG" >&2 || true
  fail "smoke LoadBalancer never got an EXTERNAL-IP (cloud-provider-kind not wired up)"
fi
ok "LoadBalancer provisioning works (smoke got ${lb_ip})"

log "setup-kind complete: kind=${KIND_CLUSTER} cpk=container ${CPK_CONTAINER}"