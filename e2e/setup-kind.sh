#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?SUPABASE_FQDN not set (needed for kind apiServerAddress)}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
CPK_VERSION="${CPK_VERSION:-v0.12.0}"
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

# ── cloud-provider-kind (Docker image, host network) ───────────────────

STARTED_CPK=0
if docker ps --format '{{.Names}}' | grep -qx "$CPK_CONTAINER"; then
  log "cloud-provider-kind already running as container ${CPK_CONTAINER}"
else
  docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true

  log "Pulling ${CPK_IMAGE}…"
  docker pull "$CPK_IMAGE" || fail "docker pull failed: ${CPK_IMAGE}"

  log "Starting cloud-provider-kind container (host network)…"
  sudo docker run -d \
    --name "$CPK_CONTAINER" \
    --network host \
    -v /var/run/docker.sock:/var/run/docker.sock \
    "$CPK_IMAGE" -enable-lb-port-mapping \
    >/dev/null || fail "docker run failed for ${CPK_IMAGE}"

  STARTED_CPK=1
fi

cleanup_cpk() {
  if [ "$STARTED_CPK" = 1 ]; then
    docker rm -f "$CPK_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup_cpk EXIT

# IMAGE="bitnami/nginx"

# docker pull --platform linux/amd64 "$IMAGE"

# ARCH="linux/amd64"          # adjust to match your host: `uname -m` → amd64 or arm64
# TMPFILE=$(mktemp)
# docker image save --platform "${ARCH}" "${IMAGE}" -o "${TMPFILE}"
# kind load image-archive "${TMPFILE}" --name "${KIND_CLUSTER}"
# rm -f "${TMPFILE}"

log "setup-kind complete: kind=${KIND_CLUSTER} cpk=container ${CPK_CONTAINER} (log: ${CPK_LOG})"