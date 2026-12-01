# OpenTenant Platform

[![Helm](https://img.shields.io/badge/Helm-0F1689?style=for-the-badge&logo=helm&logoColor=white)](https://helm.sh)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)](https://kubernetes.io)
[![Terraform](https://img.shields.io/badge/Terraform-844FBA?style=for-the-badge&logo=terraform&logoColor=white)](https://www.terraform.io)
[![Vault](https://img.shields.io/badge/Vault-FFD700?style=for-the-badge&logo=vault&logoColor=black)](https://www.vaultproject.io/)
[![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

**An embeddable, out-of-the-box hosting backend.** Point it at a Helm chart and a Kubernetes cluster, and it gives every customer their own isolated, white-label instance, all through one REST API you can call from your own product.

- **Bring any chart.** Your own, or one from [Artifact Hub](https://artifacthub.io). A tenant is just `chartSource` + optional version and values.
- **Isolation by default.** One namespace, one Secret and one Helm release per tenant.
- **Secrets stay in Vault.** The API is stateless; tenant credentials are never kept in application state, and kubeconfigs are write-only.
- **Zero-touch rotation.** Change a value in Vault and the tenant's pods roll automatically.
- **Embeddable.** Plain REST + OpenAPI. Put it behind your own domain and drive it from your backend or UI.

---

## How it works

```
 Your product ──REST──▶ OpenTenant Platform ──writes──▶ Vault
 (UI / backend)               │                           │ tenants/{user}/{tenant}
                              │ terraform apply           │
                              ▼                           ▼
                       Your Kubernetes cluster ◀──reads── External Secrets Operator
                       ┌──────────────────────────────────────────────────┐
                       │ per tenant:  Namespace                           │
                       │              ExternalSecret → Secret             │
                       │              Helm release (your chart)           │
                       └──────────────────────────────────────────────────┘
                                          ▲
                                   Reloader rolls pods when the Secret changes
```

1. **Register a cluster.** Upload a kubeconfig; the platform validates it and stores it in Vault.
2. **Create a tenant.** Send a chart source, version, values and environment; the platform writes the tenant record to Vault.
3. **Deploy.** Start a Terraform run. Every tenant record becomes a namespace, an `ExternalSecret` and a Helm release.
4. **Operate.** Poll the run for status and logs. Rotate credentials in Vault and Reloader restarts only that tenant's pods.

---

## Quick start

### 1. Run the platform

```bash
git clone https://github.com/opentenant/platform.git
cd platform
cp .env.example .env          # fill in the variables from "Configuration" below
touch secrets/github-app.pem  # only so the compose bind mount has a file to bind
docker build . --tag=opentenant/platform
docker compose up
```

This starts the API on `:7001` and a **dev-mode** Vault on `:1234` (in-memory, root token). Swagger UI is at `/api` and the Scalar reference at `/docs`.

### 2. Prepare a cluster (once)

You need External Secrets Operator (serving `external-secrets.io/v1`), a `ClusterSecretStore` pointing at your Vault, and Reloader. See [Cluster prerequisites](#cluster-prerequisites). For local testing, `e2e/setup-kind.sh` does all of it on a kind cluster.

### 3. Deploy a tenant

Every call carries a user JWT (`Authorization: Bearer …`); see [Authentication](#authentication).

```bash
# Register the cluster
CLUSTER_ID=$(curl -s -X POST $PLATFORM_URL/k8s/clusters \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d "$(jq -n --arg kc "$(cat ~/.kube/config)" '{name:"prod-eu", kubeconfig:$kc}')" \
  | jq -r .id)

# Create a tenant from a chart
curl -s -X POST $PLATFORM_URL/platform/connect/project/acme-prod \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{
        "chartSource": "oci://ghcr.io/example/my-app-chart",
        "chartVersion": "1.4.0",
        "defaultValues": { "replicaCount": 2 },
        "env": { "PLATFORM_HOST": "https://platform.example.com" }
      }'

# Deploy: start a Terraform run and poll it
RUN_ID=$(curl -s -X POST $PLATFORM_URL/k8s/terraform/runs \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d "{\"clusterId\":\"$CLUSTER_ID\"}" | jq -r .id)

curl -s $PLATFORM_URL/k8s/terraform/runs/$RUN_ID -H "Authorization: Bearer $JWT" | jq '{status, exitCode}'
```

When the run reports `succeeded`, the namespace `opentenant-acme-prod` exists with your chart installed in it.

> **Tenant IDs become Kubernetes names.** The ID in `/connect/project/:id` is used for the namespace (`<prefix><id>`), the Helm release and the Secret. Use lowercase letters, digits and `-` only, and keep it short (Helm release names are limited to 53 characters; namespaces to 63 including the prefix). The API does not validate this yet.

---

## Core concepts

| Concept | What it is |
|---|---|
| **User** | An authenticated caller. Every cluster, run and tenant is scoped to the user ID in the JWT. |
| **Cluster** | A Kubernetes cluster registered with a kubeconfig. Stored in Vault and never returned by the API. |
| **Tenant** | One isolated instance: a record in Vault (`tenants/{userId}/{tenantId}`) describing the chart, version, values and environment. |
| **Run** | A Terraform apply (or plan) that reconciles the tenant records in Vault with the cluster. |

### One release = one instance

Multi-tenancy lives in the deployment layer. Another tenant means another release of the same chart in its own namespace, not a setting inside a running one. A credential change rolls only that tenant's pods, so the blast radius is one tenant.

### The chart contract

A chart is compatible if it honours these values, which the platform sets on every release:

```yaml
tenant:
  name: <tenantId>
existingSecret: <tenantId>-supabase     # Secret with the whole tenant record; consume via envFrom
podAnnotations:
  reloader.stakater.com/auto: "true"    # Reloader rolls pods when that Secret changes
image:
  tag: <imageTag>                       # only when a run is started with imageTag
```

Values are merged in this order, later wins: the tenant's `defaultValues` → the module's `chart_values` variable → the platform-managed values above.

Every field of the tenant record (including everything you pass in `env`) lands as a key in the Secret `<tenantId>-supabase`. No variable name is hardcoded in the platform, so adding a field needs no code change. Ingress, domains and TLS are the chart's responsibility.

### What a run creates

For each `tenants/<userId>/<tenantId>` record, `tf/main.tf` creates:

| Resource | Name | Purpose |
|---|---|---|
| `kubernetes_namespace` | `<NAMESPACE_PREFIX><tenantId>` | Isolation boundary, labelled `opentenant.io/tenant` and `opentenant.io/user` |
| `kubernetes_manifest` (`ExternalSecret`) | `<tenantId>-supabase` | Copies the Vault record into a Secret through the `ClusterSecretStore` |
| `helm_release` | `<tenantId>` | Installs `chartSource` / `chartVersion` with the merged values |

A `check` block fails the run if any record has no `chartSource`. To **remove** a tenant, delete its Vault record and start another run: Terraform destroys that tenant's namespace and release.

---

## Authentication

The API trusts a Supabase Auth JWT: the guard validates the token against `SUPABASE_JWKS_URL` and uses the user ID from it. For embedding, that means:

- Use Supabase Auth (hosted or self-hosted) as the identity provider for your product, **or** mint tokens your Supabase instance accepts.
- Call the API from your frontend with the user's JWT, or from your backend on the user's behalf.

The user ID in the JWT is the isolation key for clusters, runs and tenants. A user can only see their own.

---

## API reference

All endpoints require `Authorization: Bearer <JWT>` unless marked otherwise. Interactive docs: `GET /api` (Swagger) and `GET /docs` (Scalar).

### Clusters

| Method | Endpoint | Description |
|---|---|---|
| POST | `/k8s/clusters` | Register a cluster. Body `{ name, kubeconfig, endpoint? }`. The kubeconfig is validated and the API server is pinged; `valid` reports the result. |
| GET | `/k8s/clusters` | List your clusters (kubeconfig omitted). |
| GET | `/k8s/clusters/:clusterId` | Get one cluster. |
| DELETE | `/k8s/clusters/:clusterId` | Forget the cluster. This does **not** touch workloads on it. |

Kubeconfigs with `exec` or `auth-provider` entries are rejected unless `K8S_ALLOW_EXEC_PLUGINS=true`, and kubeconfigs that reference certificate or key **file paths** are always rejected: embed the data instead.

### Tenants

| Method | Endpoint | Description |
|---|---|---|
| POST | `/platform/connect/project/:tenantId` | Create a tenant (idempotent). Body: `chartSource` (required), `chartVersion`, `defaultValues`, `env`. Returns `{ status: 'on', chartSource }`. |
| GET | `/platform/tenant/:tenantId` | Read a tenant (credentials omitted). |
| PUT | `/platform/tenant/:tenantId/:status` | Set `serviceStatus` to `on` or `off` in the record. See [Known gaps](#known-gaps). |

Creating a tenant that already exists with `serviceStatus: on` returns the existing one without changes.

### Runs

| Method | Endpoint | Description |
|---|---|---|
| POST | `/k8s/terraform/runs` | Start a run. Body `{ clusterId, imageTag?, planOnly? }`. Returns `409 run_already_in_progress` if one is active for that cluster. |
| GET | `/k8s/terraform/runs` | List runs. |
| GET | `/k8s/terraform/runs/:runId` | `status` (`running` / `succeeded` / `failed`), `exitCode`, and the last 64 KiB of output. |

How a run executes:

1. The module from `TF_MODULE_PATH` is copied into `TF_WORK_DIR/{userId}/{clusterId}`. `.terraform*` and `*.tfstate*` are never overwritten, so state and the provider cache persist between runs.
2. The cluster's kubeconfig is written to that directory with `0600` permissions.
3. `terraform init`, then `apply` (or `plan -detailed-exitcode` for `planOnly`).
4. Output is flushed to Vault about every two seconds, so polling shows near-real-time progress. A run is killed after 30 minutes.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                  OpenTenant Platform (NestJS, stateless)             │
│  @UseGuards(withSupabase) – validates the JWT, injects userClaims    │
│                                                                      │
│  K8sController      /k8s/clusters, /k8s/terraform/runs               │
│  SupabaseController /platform/connect/project, /platform/tenant      │
│  Optional:          Supabase Connect · Git pipelines · webhooks      │
│                                                                      │
│  K8sService ─▶ TerraformRunner (spawns `terraform`)                  │
└───────────────────────────────┬──────────────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│                 HashiCorp Vault (kv-v2, mount `secret`)              │
│  tenants/{userId}/{tenantId}         tenant records                  │
│  users/{userId}/k8s-clusters/{id}    registered clusters             │
│  users/{userId}/k8s-tf-runs/{id}     run status + log tail           │
└───────────────┬──────────────────────────────────┬───────────────────┘
                │ terraform lists + reads          │ ESO reads the record
                ▼                                  ▼
┌──────────────────────────────────────────────────────────────────────┐
│     Kubernetes: Namespace + ExternalSecret + Helm release per tenant │
│     ESO ─▶ Secret ─▶ Reloader ─▶ pods roll on change                 │
└──────────────────────────────────────────────────────────────────────┘
```

### Vault layout

| Path | Content |
|---|---|
| `secret/tenants/{userId}/{tenantId}` | Tenant record (see below) |
| `secret/users/{userId}/k8s-clusters/{clusterId}` | Cluster record including the kubeconfig (never returned) |
| `secret/users/{userId}/k8s-tf-runs/{runId}` | Run status, exit code, log tail |

### The tenant record

```json
{
  "id": "acme-prod",
  "name": "oci://ghcr.io/example/my-app-chart",
  "user": "<userId>",
  "serviceStatus": "on",
  "region": "default",
  "chartSource": "oci://ghcr.io/example/my-app-chart",
  "chartVersion": "1.4.0",
  "tenantChart": "oci://ghcr.io/example/my-app-chart",
  "defaultValues": { "replicaCount": 2 },
  "created": 1700000000000,
  "updated": 1700000000000,
  "created_at": "1700000000000",
  "PLATFORM_HOST": "https://platform.example.com"
}
```

Everything you pass in `env` is merged in at the top level. All fields become keys in the tenant's Secret.

---

## Cluster prerequisites

These belong to whoever administers the cluster and Vault. A deploy-time role cannot enable auth methods.

**1. External Secrets Operator.** The module creates `ExternalSecret` objects at `apiVersion: external-secrets.io/v1`, so install a chart that serves `v1`. Older charts (for example `0.10.x`) only serve `v1beta1`, and the plan fails with `API did not recognize GroupVersionKind`.

```sh
helm repo add external-secrets https://charts.external-secrets.io 2>/dev/null
helm repo update

helm upgrade --install external-secrets external-secrets/external-secrets \
  --namespace external-secrets --create-namespace \
  --version 2.9.0 \
  --set installCRDs=true --wait

# verify v1 is served
kubectl get crd externalsecrets.external-secrets.io \
  -o jsonpath='{range .spec.versions[*]}{.name}{" served="}{.served}{"\n"}{end}'
```

**2. A Vault policy and Kubernetes-auth role** for ESO:

```sh
vault policy write opentenant-tenants - <<'HCL'
path "secret/data/tenants/*"     { capabilities = ["read", "list"] }
path "secret/metadata/tenants/*" { capabilities = ["read", "list"] }
HCL

vault write auth/kubernetes/role/external-secrets \
  bound_service_account_names=external-secrets \
  bound_service_account_namespaces=external-secrets \
  policies=opentenant-tenants \
  ttl=1h
```

**3. The `ClusterSecretStore`** named by `CLUSTER_SECRET_STORE_NAME`:

```yaml
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore
metadata:
  name: vault-backend
spec:
  provider:
    vault:
      server: https://vault.example.com   # no trailing slash
      # caBundle: <base64 CA cert>        # only for self-signed TLS
      path: secret                        # KV v2 mount name
      version: v2
      auth:
        kubernetes:
          mountPath: kubernetes
          role: external-secrets
```

```sh
kubectl apply -f external-secrets.yml
kubectl get clustersecretstore vault-backend   # wait until it is Ready
```

**4. Reloader**, so pods roll when a tenant Secret changes:

```sh
helm repo add stakater https://stakater.github.io/stakater-charts
helm repo update
helm install reloader stakater/reloader
```

**5. Connecting an external Vault.** If Vault runs outside the cluster, configure its Kubernetes auth method with explicit reviewer credentials so it can validate service-account tokens:

```bash
kubectl create serviceaccount vault-reviewer -n external-secrets
kubectl create clusterrolebinding vault-reviewer-binding \
  --clusterrole=system:auth-delegator \
  --serviceaccount=external-secrets:vault-reviewer
# On Kubernetes 1.24+ create the token Secret for the account yourself.
TOKEN_REVIEWER_JWT=$(kubectl get secret vault-reviewer-token -n external-secrets \
  -o jsonpath='{.data.token}' | base64 --decode)

vault write auth/kubernetes/config \
    kubernetes_host="https://<api-server>:6443" \
    token_reviewer_jwt="${TOKEN_REVIEWER_JWT}" \
    disable_iss_validation=true \
    disable_local_ca_jwt=true \
    kubernetes_ca_cert="$(cat /path/to/cluster-ca.crt)"
```

The credential-rotation loop then closes end to end: change a value in Vault → ESO refreshes the Secret (within `secret_refresh_interval`, default 5 minutes) → Reloader detects the change → that tenant's pods roll.

---

## Configuration

Create a `.env` file in the root. The first five groups are all the hosting core needs.

```bash
# 1. Identity: the Supabase project whose JWTs the API trusts
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key
SUPABASE_SECRET_KEY=your_service_role_key
SUPABASE_JWKS_URL=https://your-project.supabase.co/auth/v1/.well-known/jwks.json

# 2. Identity database (read by TypeORM: auth.users)
DB_HOST=db.your-project.supabase.co
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_db_password
DB_NAME=postgres

# 3. Vault
VAULT_ADDR=https://vault.your-domain.com        # base address (used by Terraform)
VAULT_URL=https://vault.your-domain.com/v1      # API base used by the NestJS client
VAULT_TOKEN=your_vault_token

# 4. Service
PLATFORM_HOST=http://localhost:7001
WEBAPP_HOST=http://localhost:8080
PLATFORM_PORT=7001
COOKIE_SECRET=your-strong-secret-here           # min 32 chars

# 5. Terraform runner
TF_MODULE_PATH=/app/tf                          # required to start a run
TF_WORK_DIR=/app/.tf-runs                       # state + per-(user,cluster) work dirs
TF_PLUGIN_CACHE_DIR=/app/.tf-runs/.plugins      # shared provider cache
TENANT_MOUNT=secret
TENANT_PREFIX=tenants
NAMESPACE_PREFIX=opentenant-                    # namespace = <prefix><tenantId>
CLUSTER_SECRET_STORE_NAME=vault-backend
# K8S_ALLOW_EXEC_PLUGINS=true                   # see the security note below
```

| Variable | Purpose | Required |
|---|---|---|
| `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY` / `SUPABASE_JWKS_URL` | Identity provider for JWT validation | ✅ Yes |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | Identity database (`auth.users`) | ✅ Yes |
| `VAULT_URL` | Vault API base **including `/v1`** | ✅ Yes |
| `VAULT_ADDR` | Vault base address, passed to Terraform | ✅ Yes |
| `VAULT_TOKEN` | Vault token. Also handed to Terraform runs | ✅ Yes |
| `PLATFORM_HOST` / `WEBAPP_HOST` | Public URLs of the API and your frontend | ✅ Yes |
| `PLATFORM_PORT` | Listen port (default 7001) | ❌ Optional |
| `COOKIE_SECRET` | Session cookie signing secret | ✅ Yes |
| `TF_MODULE_PATH` | Directory containing the Terraform module | ✅ Yes |
| `TF_WORK_DIR` | Run directories and state (default `./.tf-runs`) | ❌ Optional |
| `TF_PLUGIN_CACHE_DIR` | Shared provider plugin cache | ❌ Optional |
| `TENANT_MOUNT` / `TENANT_PREFIX` | Where tenants live in Vault (defaults `secret`, `tenants`) | ❌ Optional |
| `NAMESPACE_PREFIX` | Namespace prefix (default `opentenant-`) | ❌ Optional |
| `CLUSTER_SECRET_STORE_NAME` | ESO store name (default `vault-backend`) | ❌ Optional |
| `K8S_ALLOW_EXEC_PLUGINS` | Accept kubeconfigs with `exec`/`auth-provider` (EKS/GKE/AKS) | ❌ Optional |

Variables for the optional integrations (Supabase Connect, GitHub, GitLab) are listed in [Optional integrations](#optional-integrations).

> **Security note on `K8S_ALLOW_EXEC_PLUGINS`.** An `exec` block lets a kubeconfig run arbitrary commands inside the platform container, which has `VAULT_TOKEN` in its environment. Leave it off unless you trust everyone who can register clusters.

### Terraform module variables

The runner sets these from the environment; you rarely touch them directly.

| Variable | Default | Description |
|---|---|---|
| `vault_address` / `vault_token` | n/a | From `VAULT_ADDR` / `VAULT_TOKEN` |
| `kubeconfig_path` | n/a | The per-run `.kubeconfig` file |
| `tenant_mount` / `tenant_prefix` | `secret` / `tenants` | Where to list tenants |
| `namespace_prefix` | `opentenant-` | Namespace prefix |
| `cluster_secret_store_name` | `vault-backend` | ESO store to reference |
| `secret_refresh_interval` | `5m` | How often ESO re-reads the record |
| `chart_values` | `{}` | Extra values for every tenant |
| `image_tag` | `""` | Image tag for every tenant; empty keeps the chart default |

Notes: the module needs Terraform >= 1.8 and builds `for_each` maps only from non-sensitive IDs (secret data is read through a separate map). `kubernetes_manifest` contacts the cluster at **plan** time, so the ExternalSecret CRD must already be installed. `vault_kv_secret_v2` emits a deprecation warning in favour of the ephemeral resource; that variant can't feed `for_each`, so the warning is expected for now.

---

## Running it

### Docker Compose

```bash
docker build . --tag=opentenant/platform
docker compose up
```

- **`opentenant-platform`** mounts `./tf` read-only at `/app/tf` and a named volume `terraform-state` at `/app/.tf-runs`. The volume **must persist**: without it every apply tries to re-create every tenant. The image must contain the `terraform` binary.
- **`opentenant-vault`** runs Vault in **dev mode** (in-memory, root token = `VAULT_TOKEN`, port `1234`) with a health check the platform waits on. Uncomment the volumes in the compose file for persistence. Do not use dev mode in production.
- Networks: an `isolated` internal network and a `public` bridge; both services join both.

### Embedding behind your own domain

Serve everything from one domain through a reverse proxy so your frontend avoids cross-origin issues. Minimal nginx:

```nginx
upstream platform { server ${PLATFORM_FQDN}; }

server {
    listen 80;

    location /platform/ { proxy_pass http://platform; }
    location /k8s/      { proxy_pass http://platform; }
    location /git/      { proxy_pass http://platform; }   # only if you use Git integrations
    location /api       { proxy_pass http://platform; }   # Swagger UI
    location /docs      { proxy_pass http://platform; }   # Scalar reference
}
```

If you use Git webhooks, `/git/webhook/*` must bypass any body-rewriting layer so signature verification sees the exact bytes the provider sent.

### Development

```bash
npm install
npm run start:dev   # watch mode
npm run lint
npm test
```

The session middleware uses `secure: true` and `sameSite: 'none'`, so browsers only send the cookie over HTTPS. Use a TLS-terminating proxy or a tunnel when exercising OAuth flows.

---

## End-to-end tests

`e2e/` deploys a real tenant through the API into a kind cluster. It is designed to run in an **isolated GitHub Actions job** (a fresh runner, so nothing is reused between runs).

```
env.sh                 sets env, writes .env, installs the vault CLI, builds the image, starts compose
e2e/run.sh
 ├─ setup-kind.sh      kind cluster + External Secrets Operator + static-token ClusterSecretStore
 ├─ setup-vault.sh     kv-v2 mount + read/list policy for tenants/*
 ├─ get-jwt.sh         creates/signs in the e2e user → JWT
 └─ tenant.sh          the test
```

`tenant.sh` registers the kind cluster, creates a tenant from the sample chart in `tf/hello-world`, verifies the Vault record, starts a Terraform run and polls it, then checks the namespace, the `ExternalSecret`, the Secret that ESO materialised, and that the pod is Ready.

The e2e store authenticates to Vault with a **static root token** in a Secret (dev Vault only); production should use the Kubernetes auth method above. ESO is pinned through `ESO_VERSION` in `setup-kind.sh`; any chart that serves `external-secrets.io/v1` works.

---

## Repository layout

```
src/
├── app.module.ts          # TypeORM + controllers + providers + K8sModule
├── main.ts                # bootstrap, Swagger (/api), Scalar (/docs), session, CORS
├── config.ts              # env → typed config, Vault client
├── types.ts               # DTOs & shared interfaces
├── utils.ts               # credential helpers, bootstrap templating
├── k8s/                   # cluster registry, Terraform runner, run history
├── supabase/              # tenant creation, optional Supabase Connect
├── git/  pipelines/       # optional Git integrations and migration pipelines
└── model/                 # Users (auth.users)
tf/
├── main.tf                # tenants in Vault → namespace + ExternalSecret + helm_release
├── variables.tf
└── hello-world/           # sample chart used by the e2e suite
e2e/                       # kind + Vault + ESO end-to-end scripts
docker-compose.yml
```

---

## Known gaps

Worth fixing before relying on this in production.

- **A run applies all tenants in Vault, not only the caller's.** The module lists everything under `tenants/`, while clusters, runs and state are scoped per user. Two users with their own clusters would each deploy every user's tenants. Scope the listing to `tenants/<userId>/` (pass the user ID as a variable) or add a tenant → cluster mapping. This is the most important item to fix before multi-user use.
- **`serviceStatus` is not enforced.** `PUT /platform/tenant/:id/:status` updates the record, but the Terraform module doesn't read it, so toggling `off` doesn't stop the release.
- **No tenant-ID validation.** IDs become namespace, release and Secret names, so invalid characters or excessive length fail at apply time rather than at the API.
- **Silent fallback.** `createTenant` first tries the Supabase-backed path and swallows any error before falling back to the plain tenant. For pure hosting that is the intended path, but a user who has connected Supabase and hits an error there gets a plain tenant without any signal.
- **`planOnly` exit code.** `terraform plan -detailed-exitcode` returns 2 for "changes present", but any non-zero code marks the run `failed`.
- **Deleting a cluster only forgets it.** `DELETE /k8s/clusters/:id` removes the Vault record; namespaces and releases stay, and the local Terraform state remains in `TF_WORK_DIR`.
- **Local Terraform state.** State lives on the `terraform-state` volume per `(user, cluster)`. Losing the volume loses track of what was deployed. Use a remote backend beyond development.
- **Secrets in logs.** `terraform.ts` logs the full spawn environment, including `TF_VAR_vault_token`, and the token is also passed to Terraform as a plain variable. Log only the keys and use a scoped, short-lived token instead of the root token.
- **Dev defaults.** The compose Vault runs in dev mode with a root token, and the e2e `ClusterSecretStore` uses a static token. Use Kubernetes auth and a persistent Vault in production.
- **Identity is tied to Supabase Auth.** The JWT guard and the `auth.users` lookup assume a Supabase identity provider.

---

## Optional integrations

The hosting core above does not need any of these. They are kept for products that want them.

### Supabase-backed tenants

If the calling user has connected a Supabase project (**Supabase Connect**, OAuth2), `POST /platform/connect/project/:id` provisions a *Supabase tenant* instead of a plain one: it creates a dedicated Postgres role in the user's project (grants on the `public` schema), optionally runs a `bootstrapSQL` template (`{{role}}`, `{{userId}}`, `{{projectId}}`, `{{database}}` are substituted), and writes the credentials into the tenant record alongside the usual fields (`DB_*`, `SUPABASE_ANON_KEY`, `S3_*`, …). Deployment is identical afterwards.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/platform/connect` | Start the Supabase Connect OAuth2 flow (returns the redirect URI) |
| GET | `/platform/login`, `/platform/login/redirect` | OAuth2 redirect URI / HTTP redirect |
| GET | `/platform/oauth2/callback` | Exchanges the code, stores the session in Vault, redirects via magic link |
| GET | `/platform/me` | User info; reports `platform_api_not_enabled` without a Connect session |
| GET | `/platform/organizations` | Supabase organizations of the user |
| GET | `/platform/projects/:orgId` | Projects of an organization |
| POST | `/platform/migration` | Applies an ad-hoc `{ projectId, sql, name }` migration |

Extra variables: `SUPA_CONNECT_CLIENT_ID`, `SUPA_CONNECT_CLIENT_SECRET`, `TOKEN_EXPIRE_TIME` (default 3600), `TENANT_WORKER_LOGIN`. Expired Connect tokens are refreshed transparently on each call. Vault paths: `users/{userId}/session`, `users/{userId}/key`.

### Git connections and migration pipelines

Users can connect GitHub (OAuth + App installation tokens) or GitLab (SaaS or self-hosted), attach a repo/branch/path to a Supabase tenant, and have every push applied as a migration through the Supabase Management API.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/git/login/:provider/init?projectId=` | Store `projectId` in the session, return the OAuth URI (`github` \| `gitlab`) |
| GET | `/git/login/github[/redirect\|/install]`, `/git/login/callback` | GitHub OAuth and App installation |
| GET | `/git/login/gitlab[/redirect\|/callback\|/disconnect]` | GitLab OAuth |
| GET | `/git/whoami?provider=` | Provider profile for the connected account |
| GET | `/git/:platform/repos`, `/git/:platform/repos/:repo/contents/*?ref=` | List repos, browse files |
| POST | `/git/pipeline`, `/git/repo` | Attach a pipeline to a repo, or create the repo and attach |
| GET/PUT/DELETE | `/git/pipeline/:projectId`, `/git/pipelines` | Read, update (`path`/`ref`/`status`), detach, list |
| POST | `/git/webhook/github`, `/git/webhook/gitlab` | Push events (HMAC `X-Hub-Signature-256` / `X-Gitlab-Token`) |
| GET | `/validator/pipeline/:projectId/:userId` | Internal pipeline lookup |

Extra variables: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH` (or `GITHUB_APP_PRIVATE_KEY`), `GITHUB_WEBHOOK_SECRET`, `GITHUB_TOKEN_EXPIRE_TIME`, `GITHUB_USER_AGENT`, `GITLAB_HOST`, `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET`, `GITLAB_WEBHOOK_SECRET`, `GITLAB_TOKEN_EXPIRE_TIME`, `CUSTOM_GITLAB_HOST`, `GITLAB_AGENT_USER`, `GITLAB_COM_AGENT_USER`. The compose file mounts `./secrets/github-app.pem` at `/run/secrets/github-app.pem`; run `touch secrets/github-app.pem` first, or Docker creates a *directory* there and signing fails with `EISDIR`.

Known gaps for this part:

- **Raw-body capture is missing in `main.ts`.** `/git/webhook/github` needs `req.rawBody` for HMAC verification and answers `400 Missing raw body` until the app is created with `rawBody: true` (or an `express.json({ verify })` middleware is mounted before Nest's body parser).
- **Pipeline Vault keys are inconsistent.** `attachPipeline` writes `pipelines/{userId}/{key(projectId)}`, the webhook rewrites `pipelines/{userId}/{key(repoFullName)}`, and `detachPipeline` deletes `pipelines/repoIndex/{key(projectId)}` instead of the repo key.
- **One pipeline per project, one project per repo.** The webhook finds the pipeline by scanning for `repoFullName`.
- **Directory vs. file.** `path` is documented as a migrations directory with SHA-256 tracking, but the webhook fetches a single file and applies it as SQL.
- **`GET /git/login/installation/callback` throws**, so the GitHub App installation ID is not persisted yet.
- **`/validator/pipeline/...` is unauthenticated.** Guard it or restrict it to internal traffic.

---

## License

MIT License. See [LICENSE](LICENSE).

## Links

- Website: [opentenant.org](https://opentenant.org)
- GitHub: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Documentation: [platform.opentenant.org/docs](https://platform.opentenant.org/docs)

Open source, self-hostable, and privacy-first.