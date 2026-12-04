#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?SUPABASE_FQDN not set (needed for kind apiServerAddress)}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"

command -v kind     >/dev/null || fail "kind not found (https://kind.sigs.k8s.io/)"
command -v kubectl  >/dev/null || fail "kubectl not found"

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

CPK_VERSION="${CPK_VERSION:-v0.7.0}"
CPK_BIN="${CPK_BIN:-/usr/local/bin/cloud-provider-kind}"

if ! command -v cloud-provider-kind >/dev/null 2>&1; then
  arch="$(uname -m)"; case "$arch" in x86_64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  curl -fsSL -o "$CPK_BIN" \
    "https://github.com/kubernetes-sigs/cloud-provider-kind/releases/download/${CPK_VERSION}/cloud-provider-kind_${CPK_VERSION#v}_${os}_${arch}.tar.gz" \
    || { echo "cloud-provider-kind download failed" >&2; exit 1; }
  # (if the release is a .tar.gz, extract it; if it's a raw binary, drop the tar step)
  chmod +x "$CPK_BIN"
fi

# Run it in the background; it connects to the kind cluster via Docker.
cloud-provider-kind >/tmp/cloud-provider-kind.log 2>&1 &
CPK_PID=$!
trap 'kill "$CPK_PID" 2>/dev/null || true' EXIT

# Wait until it has noticed the cluster.
for i in $(seq 1 30); do
  grep -qi 'kind' /tmp/cloud-provider-kind.log 2>/dev/null && break
  sleep 1
done

kubectl --context "kind-${KIND_CLUSTER}" cluster-info >/dev/null
ok "kubectl context works"