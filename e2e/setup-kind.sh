#!/bin/bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${SUPABASE_FQDN:?SUPABASE_FQDN not set (needed for kind apiServerAddress)}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
CPK_VERSION="${CPK_VERSION:-v0.7.0}"
CPK_BIN="${CPK_BIN:-/usr/local/bin/cloud-provider-kind}"
CPK_LOG="${CPK_LOG:-/tmp/cloud-provider-kind.log}"
CPK_PIDFILE="${CPK_PIDFILE:-/tmp/cloud-provider-kind.pid}"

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

# ── cloud-provider-kind ────────────────────────────────────────────────
# Required on kind: without it, Services of type LoadBalancer never get an
# EXTERNAL-IP and `helm upgrade --install ingress-nginx … --wait` times out
# with "context deadline exceeded".

if [ -x "$CPK_BIN" ]; then
  log "cloud-provider-kind already at ${CPK_BIN}"
else
  log "Downloading cloud-provider-kind ${CPK_VERSION} → ${CPK_BIN}"
  case "$(uname -m)" in
    x86_64)          arch=amd64 ;;
    aarch64|arm64)   arch=arm64 ;;
    *)               fail "unsupported arch: $(uname -m)" ;;
  esac
  case "$(uname -s)" in
    Linux)  os=linux  ;;
    Darwin) os=darwin ;;
    *)      fail "unsupported OS: $(uname -s)" ;;
  esac
  # Actual asset name is cloud-provider-kind_<ver>_<os>_<arch>.tar.gz where
  # <ver> keeps the leading 'v'.
  url="https://github.com/kubernetes-sigs/cloud-provider-kind/releases/download/${CPK_VERSION}/cloud-provider-kind_${CPK_VERSION}_${os}_${arch}.tar.gz"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  curl -fsSL -o "${tmp}/cpk.tar.gz" "$url" \
    || fail "download failed: $url"
  tar -xzf "${tmp}/cpk.tar.gz" -C "$tmp"
  # Some releases nest the binary in a subdir; find it.
  src="$(find "$tmp" -type f -name cloud-provider-kind -perm -u+x | head -n1)"
  [ -n "$src" ] || fail "cloud-provider-kind binary not found in archive"
  install -m 0755 "$src" "$CPK_BIN"
  ok "installed ${CPK_BIN}"
fi

# ── start (once) ───────────────────────────────────────────────────────
if [ -f "$CPK_PIDFILE" ] && kill -0 "$(cat "$CPK_PIDFILE")" 2>/dev/null; then
  log "cloud-provider-kind already running (pid $(cat "$CPK_PIDFILE"))"
else
  log "Starting cloud-provider-kind…"
  : > "$CPK_LOG"
  "$CPK_BIN" >"$CPK_LOG" 2>&1 &
  CPK_PID=$!
  echo "$CPK_PID" > "$CPK_PIDFILE"

  # Kill it on exit *only* if we started it (a caller may have brought its own).
  trap 'kill "$(cat "$CPK_PIDFILE")" 2>/dev/null || true; rm -f "$CPK_PIDFILE"' EXIT

  # It auto-discovers kind clusters via Docker labels — no flags needed. Wait
  # for it to log a kind cluster name, or fail loudly if it never does.
  ready=0
  for _ in $(seq 1 30); do
    if grep -qi "kind-${KIND_CLUSTER}" "$CPK_LOG" 2>/dev/null \
       || grep -qi 'kind' "$CPK_LOG" 2>/dev/null; then
      ready=1; break
    fi
    if ! kill -0 "$CPK_PID" 2>/dev/null; then
      echo "---- cloud-provider-kind log ----" >&2
      cat "$CPK_LOG" >&2
      fail "cloud-provider-kind exited during startup"
    fi
    sleep 1
  done
  [ "$ready" = 1 ] || { cat "$CPK_LOG" >&2; fail "cloud-provider-kind did not see a kind cluster within 30s"; }
  ok "cloud-provider-kind running (pid ${CPK_PID})"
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
    app: cpk-smoke   # matches nothing; the pods aren't needed for LB provisioning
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
  cat "$CPK_LOG" >&2
  fail "smoke LoadBalancer never got an EXTERNAL-IP (cloud-provider-kind not wired up)"
fi
ok "LoadBalancer provisioning works (smoke got ${lb_ip})"

log "setup-kind complete: kind=${KIND_CLUSTER} cpk=pid $(cat "$CPK_PIDFILE" 2>/dev/null || echo '?')"