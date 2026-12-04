#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/helpers.sh"

: "${PLATFORM_URL:?PLATFORM_URL not set}"
: "${JWT:?JWT not set (run e2e/get-jwt.sh or export a real JWT)}"
: "${VAULT_URL:?VAULT_URL not set}"
: "${VAULT_TOKEN:?VAULT_TOKEN not set}"

KUBECONFIG_PATH="${KUBECONFIG_PATH:-$HOME/.kube/config}"
KIND_CLUSTER="${KIND_CLUSTER:-opentenant-e2e}"
NAMESPACE_PREFIX="${NAMESPACE_PREFIX:-opentenant-}"
K8S_CONTEXT="kind-${KIND_CLUSTER}"
PROJECT_ID="${PROJECT_ID:-e2e-proj-$(date +%s)}"
MOUNT="${TENANT_MOUNT:-secret}"
PREFIX="${TENANT_PREFIX:-tenants}"
CHART_SOURCE="${CHART_SOURCE:-./hello-world}"

vault_cmd() { VAULT_ADDR="$VAULT_ADDR" VAULT_TOKEN="$VAULT_TOKEN" vault "$@"; }
echo $(kubectl cluster-info --context "kind-${KIND_CLUSTER}")
# Derive the platform userId from the JWT so Vault paths match.
USER_ID=$(echo "$JWT" | cut -d. -f2 \
  | tr '_-' '/+' \
  | awk '{l=length($0)%4; if(l==2)$0=$0"=="; else if(l==3)$0=$0"="; print}' \
  | base64 -d 2>/dev/null \
  | jq -r '.sub // empty')
[[ -n "$USER_ID" ]] || fail "could not extract sub (userId) from JWT"
ok "userId=${USER_ID}"

# ---- 0. Create API Key for k8s ----
APIKEY_BODY='{"roles":["admin"], "expiration":999999999999}'
APIKEY_JSON=$(call_api POST "/apikey" "$APIKEY_BODY")
export APIKEY=$(echo "$APIKEY_JSON" | jget '.apikey')
echo "apikey: ${APIKEY}"

# ---- 1. Register cluster ----
log "➡️  Registering kind cluster with the platform..."
export KUBECONFIG_YAML=$(kind get kubeconfig --name "$KIND_CLUSTER")
REGISTER_BODY=$(jq -n --arg name "e2e-${KIND_CLUSTER}" \
                       --arg kc "$KUBECONFIG_YAML" \
                       '{name: $name, kubeconfig: $kc}')
CLUSTER_JSON=$(call_api_k8s POST "/k8s/clusters" "$REGISTER_BODY")
echo "$CLUSTER_JSON"
export CLUSTER_ID=$(echo "$CLUSTER_JSON" | jget '.id')
CLUSTER_VALID=$(echo "$CLUSTER_JSON" | jget '.valid')
[[ -n "$CLUSTER_ID" ]] || fail "no cluster id in register response"
[[ "$CLUSTER_VALID" == "true" ]] || {
  echo "$CLUSTER_JSON" | jq . >&2; fail "cluster registered but marked invalid"
}
ok "cluster registered: ${CLUSTER_ID} (valid=true)"
ESO_NAMESPACE="${ESO_NAMESPACE:-external-secrets}"
ESO_VERSION="${ESO_VERSION:-0.18.2}"
CLUSTER_SECRET_STORE_NAME="${CLUSTER_SECRET_STORE_NAME:-vault-backend}"

# ---- 1.5 Install ESO + ClusterSecretStore ----
log "▶  install ESO + ClusterSecretStore '${CLUSTER_SECRET_STORE_NAME}'"
INSTALL_RESP=$(call_api_k8s POST "/k8s/clusters/${CLUSTER_ID}/eso/install" "$(jq -n \
  --arg ns "$ESO_NAMESPACE" \
  --arg ver "$ESO_VERSION" \
  --arg store "$CLUSTER_SECRET_STORE_NAME" \
  '{namespace:$ns, version:$ver, storeName:$store}')")

INSTALLED=$(printf '%s' "$INSTALL_RESP" | jget '.installed')
READY=$(printf '%s'     "$INSTALL_RESP" | jget '.ready')
STORE_READY=$(printf '%s' "$INSTALL_RESP" | jget '.storeReady')

[[ "$INSTALLED"   == "true" ]] || fail "ESO not installed: $INSTALL_RESP"
[[ "$READY"       == "true" ]] || fail "ESO not ready: $INSTALL_RESP"
[[ "$STORE_READY" == "true" ]] || fail "ClusterSecretStore not ready: $INSTALL_RESP"
ok "ESO installed and store ready"

log "▶  verify via status endpoint"
STATUS_RESP=$(call_api_k8s GET \
  "/k8s/clusters/${CLUSTER_ID}/eso/status?namespace=${ESO_NAMESPACE}&storeName=${CLUSTER_SECRET_STORE_NAME}")

[[ "$(printf '%s' "$STATUS_RESP" | jget '.installed')"  == "true" ]] \
  || fail "status says ESO missing: $STATUS_RESP"
[[ "$(printf '%s' "$STATUS_RESP" | jget '.storeReady')" == "true" ]] \
  || fail "status says store not ready: $STATUS_RESP"
ok "status endpoint confirms ready"

# ---- 2. Create the helm tenant through the API ----
# The e2e user has no Supabase OAuth session, so createSupabaseTenant throws
# and SupabaseService.createTenant falls back to createHelmTenant.
log "➡️  Creating helm tenant ${PROJECT_ID} via the platform API..."
CONNECT_BODY=$(jq -n \
  --arg cs  "$CHART_SOURCE" \
  --arg uid "$USER_ID" \
  --arg pid "$PROJECT_ID" \
  --arg cid  "$CLUSTER_ID" \
  --arg ph  "$PLATFORM_URL" \
  '{
     chartSource: $cs,
     clusterId: $cid,
     env: {
       TENANT_USER_ID: $uid,
       SUPABASE_PROJECT_ID: $pid,
       PLATFORM_HOST: $ph
     }
   }')
CONNECT_JSON=$(call_api POST "/platform/connect/${CLUSTER_ID}/${PROJECT_ID}" "$CONNECT_BODY")
[[ "$(echo "$CONNECT_JSON" | jget '.status')" == "on" ]] \
  || { echo "$CONNECT_JSON" >&2; fail "connect did not return status=on"; }
[[ "$(echo "$CONNECT_JSON" | jget '.chartSource')" == "$CHART_SOURCE" ]] \
  || fail "connect response chartSource mismatch"
ok "tenant created via API"

# ---- 2b. Read it back through the API ----
log "🔍 GET /platform/tenant/${CLUSTER_ID}/${PROJECT_ID}..."
TENANT_JSON=$(call_api GET "/platform/tenant/${CLUSTER_ID}/${PROJECT_ID}")
[[ "$(echo "$TENANT_JSON" | jget '.id')" == "$PROJECT_ID" ]]        || fail "tenant id mismatch: $TENANT_JSON"
[[ "$(echo "$TENANT_JSON" | jget '.user')" == "$USER_ID" ]]         || fail "tenant user mismatch"
[[ "$(echo "$TENANT_JSON" | jget '.serviceStatus')" == "on" ]]      || fail "tenant serviceStatus != on"
[[ "$(echo "$TENANT_JSON" | jget '.chartSource')" == "$CHART_SOURCE" ]] || fail "tenant chartSource mismatch"
ok "tenant readable via API"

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
log "⏳ Waiting for terraform run..."
FINAL=$(poll_run "$RUN_ID" 80)
ok "terraform run succeeded (exit 0)"

# ---- 5. Verify cluster state ----
NAMESPACE="${NAMESPACE_PREFIX}${PROJECT_ID}"
log "🔍 Verifying namespace ${NAMESPACE}..."
kubectl --context "$K8S_CONTEXT" get ns "$NAMESPACE" >/dev/null \
  || fail "namespace ${NAMESPACE} was not created"
ok "namespace exists"

log "🔍 Verifying ExternalSecret ${PROJECT_ID}-supabase..."
kubectl --context "$K8S_CONTEXT" -n "$NAMESPACE" \
  get externalsecret "${PROJECT_ID}-supabase" >/dev/null \
  || fail "ExternalSecret missing"
ok "ExternalSecret exists"

log "🔍 Verifying hello-world pod is Ready..."

kubectl --context "$K8S_CONTEXT" -n "$NAMESPACE" \
  wait --for=condition=Ready pod \
  -l "app=${PROJECT_ID}-hello" --timeout=120s >/dev/null \
  || { kubectl --context "$K8S_CONTEXT" -n "$NAMESPACE" describe pods >&2; \
       fail "hello-world pod did not become Ready"; }
ok "hello-world pod is Ready"

POD_NAME=$(kubectl --context "$K8S_CONTEXT" -n "$NAMESPACE" \
  get pods -l "app=${PROJECT_ID}-hello" -o jsonpath='{.items[0].metadata.name}')
echo -e "${GREEN}🎉 tenant ${PROJECT_ID} deployed; pod=${POD_NAME}${NC}"

# ---- 6. Cleanup ----
# There's no tenant-delete endpoint, so tenant records go via vault.
cat <<EOF
CLEANUP:
  vault kv metadata delete ${MOUNT}/${PREFIX}/${USER_ID}/${PROJECT_ID}
  kubectl --context ${K8S_CONTEXT} delete ns ${NAMESPACE}
  curl -X DELETE \$PLATFORM_URL/k8s/clusters/${CLUSTER_ID} -H "Authorization: Bearer \$JWT"
EOF

$SCRIPT_DIR/dns.sh