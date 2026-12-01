#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${VAULT_URL_CLUSTER:?VAULT_URL_CLUSTER not set (URL reachable from inside kind)}"
: "${VAULT_TOKEN:?VAULT_TOKEN not set}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
ESO_NAMESPACE="${ESO_NAMESPACE:-external-secrets}"
STORE_NAME="${CLUSTER_SECRET_STORE_NAME:-vault-backend}"

command -v kind     >/dev/null || fail "kind not found (https://kind.sigs.k8s.io/)"
command -v kubectl  >/dev/null || fail "kubectl not found"
command -v helm     >/dev/null || fail "helm not found"

# ---- 1. kind cluster ----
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
  # WARNING: It is _strongly_ recommended that you keep this the default
  # (127.0.0.1) for security reasons. However it is possible to change this.
  apiServerAddress: "${SUPABASE_FQDN}"
  apiServerPort: 6443
EOF
fi
ok "kind cluster ready"

kubectl cluster-info --context "kind-${KIND_CLUSTER}" >/dev/null
ok "kubectl context works"

# ---- 2. ESO ----
ESO_VERSION="${ESO_VERSION:-0.18.2}"   # any chart that serves external-secrets.io/v1
if helm status external-secrets -n "$ESO_NAMESPACE" >/dev/null 2>&1; then
  log "ESO already installed"
else
  log "Installing/upgrading External Secrets Operator ${ESO_VERSION}..."
  helm repo add external-secrets https://charts.external-secrets.io >/dev/null 2>&1 || true
  helm repo update >/dev/null
  helm upgrade --install external-secrets external-secrets/external-secrets \
    --namespace "$ESO_NAMESPACE" --create-namespace \
    --version "$ESO_VERSION" --set installCRDs=true --wait --timeout 5m
fi
ok "ESO ready"

# ---- 3. Static Vault token secret ----
# Dev Vault uses a root token. The k8s-auth path is production-only;
# for e2e we take the simplest route that ESO supports.
kubectl -n "$ESO_NAMESPACE" create secret generic vault-token \
  --from-literal=token="$VAULT_TOKEN" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null
ok "Vault token secret present"

# ---- 4. ClusterSecretStore ----
kubectl apply -f - <<EOF >/dev/null
apiVersion: external-secrets.io/v1beta1
kind: ClusterSecretStore
metadata:
  name: ${STORE_NAME}
spec:
  provider:
    vault:
      server: ${VAULT_URL_CLUSTER}
      path: secret
      version: v2
      auth:
        tokenSecretRef:
          name: vault-token
          namespace: ${ESO_NAMESPACE}
          key: token
EOF

log "Waiting for ClusterSecretStore ${STORE_NAME} to become Ready..."
for i in $(seq 1 60); do
  if kubectl get clustersecretstore "$STORE_NAME" \
       -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null | grep -q True; then
    ok "ClusterSecretStore ready"
    exit 0
  fi
  sleep 2
done
kubectl describe clustersecretstore "$STORE_NAME" >&2 || true
fail "ClusterSecretStore ${STORE_NAME} not Ready after 120s"