# OpenTenant Platform

[![Helm](https://img.shields.io/badge/Helm-0F1689?style=for-the-badge&logo=helm&logoColor=white)](https://helm.sh)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)](https://kubernetes.io)
[![Terraform](https://img.shields.io/badge/Terraform-844FBA?style=for-the-badge&logo=terraform&logoColor=white)](https://www.terraform.io)
[![Vault](https://img.shields.io/badge/Vault-FFD700?style=for-the-badge&logo=vault&logoColor=black)](https://www.vaultproject.io/)
[![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

**An embeddable, out-of-the-box hosting backend.** Point it at a Helm chart and a Kubernetes cluster, and it gives every customer their own isolated, white-label instance, all through one REST API you can call from your own product.

- **Bring any chart.** Your own (mounted next to the Terraform module) or an OCI chart from a registry. A tenant is just `chartSource` + optional version and values.
- **Isolation by default.** One namespace, one Secret, one Helm release per tenant. Every run is scoped to one user and one cluster.
- **Secrets stay in Vault.** Tenant credentials and kubeconfigs live in Vault, never in application state. Kubeconfigs are write-only.
- **Declarative deploys.** Per-tenant deploys go through Terraform, not Helm or `kubectl`. The only imperative path is the one-time cluster-add-on bootstrap (`/k8s/clusters/:cid/{dns,ingress,eso}/install`), which runs `helm upgrade --install` for you.
- **DNS built in.** One `PUT` gives a tenant a hostname: an Ingress at `boundFQDN` → `serviceName:boundPort`, plus a matching CoreDNS `hosts` entry.
- **Embeddable.** Plain REST + OpenAPI. Put it behind your own domain and drive it from your backend or UI.

---

## Contents

- [How the pieces fit](#how-the-pieces-fit)
- [Quick start](#quick-start)
- [Core concepts](#core-concepts)
- [API reference](#api-reference)
- [DNS and ingress](#dns-and-ingress)
- [Authentication](#authentication)
- [Cluster prerequisites](#cluster-prerequisites)
- [Configuration](#configuration)
- [Mounting charts and the Terraform module](#mounting-charts-and-the-terraform-module)
- [Running it](#running-it)
- [End-to-end tests](#end-to-end-tests)
- [Repository layout](#repository-layout)
- [Known gaps](#known-gaps)
- [Optional integrations](#optional-integrations)

---

## How the pieces fit

| Tool | Job here | Who talks to it |
|---|---|---|
| **Supabase** | Identity (JWTs, `auth.users`) + Postgres for run history, logs and `pgmq` queues. Optionally the *target* of a tenant (Supabase Connect). | API, workers |
| **Vault** | Source of truth: tenant records, registered clusters' kubeconfigs, per-user sessions. | API (read/write), Terraform (read/list), ESO (read) |
| **Terraform** | Reconciler. Lists tenant records in Vault and makes the cluster match them. | `opentenant-tf` worker |
| **Kubernetes** | Where tenants run. One namespace per tenant. | Terraform (via the kubeconfig you registered) |
| **Helm** | Packages tenant workloads (installed by Terraform, one release per tenant) and cluster add-ons (installed by the API on request). | Terraform · API (add-on bootstrap) |
| **CoreDNS + ingress-nginx** | Cluster DNS + ingress controller the tenant Ingresses route through. | API (`/k8s/clusters/:cid/{dns,ingress}/*`) |
| **External Secrets Operator** | Copies a tenant's Vault record into a Kubernetes Secret in its namespace. | Lives in the cluster, reads Vault |
| **Reloader** | Rolls a tenant's pods when its Secret changes. | Lives in the cluster |

**Life of a tenant:**

```
1. POST /k8s/clusters                         kubeconfig   ─▶ Vault  users/{u}/k8s-clusters/{id}
2. POST /platform/connect/:clusterId/:id      tenant record ─▶ Vault  tenants/{u}/{c}/{tenantId}
3. POST /k8s/terraform/runs                   run row       ─▶ Postgres (status: created)
4. PUT  /k8s/terraform/runs                   job           ─▶ pgmq "tf" queue (status: queue)
5. worker: terraform init && terraform apply  (namespace + ExternalSecret + helm_release)
6. ESO materialises <tenantId>-supabase → Reloader rolls pods on change
7. stdout/stderr ─▶ pgmq "logs" ─▶ Postgres (poll via /k8s/terraform/logs/:id)
8. status: succeeded | failed
```

Everything after step 4 is async. The image runs three processes selected by env: `opentenant-api` (REST), `opentenant-tf` (runs Terraform), `opentenant-logs` (persists logs).

---

## Quick start

```bash
git clone https://github.com/opentenant/platform.git
cd platform
cp .env.example .env          # 5 required groups; see Configuration
touch secrets/github-app.pem  # only so the compose bind mount has a file to bind
docker build . --tag=opentenant/platform
docker compose up
```

API on `:7001`, Swagger at `/api`, Scalar at `/docs`. The `DB_*` database must already have `pgmq` and the `tf` schema; a local `supabase start` provides both. The e2e suite provisions everything from scratch.

Prepare the cluster once (ESO, `ClusterSecretStore`, Reloader — see [Cluster prerequisites](#cluster-prerequisites)), then:

```bash
CLUSTER_ID=$(curl -s -X POST $PLATFORM_URL/k8s/clusters \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d "$(jq -n --arg kc "$(cat ~/.kube/config)" '{name:"prod-eu", kubeconfig:$kc}')" | jq -r .id)

curl -s -X POST $PLATFORM_URL/platform/connect/$CLUSTER_ID/acme-prod \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{ "chartSource":"oci://ghcr.io/example/my-app-chart", "chartVersion":"1.4.0",
        "defaultValues":{"replicaCount":2}, "env":{"PLATFORM_HOST":"https://platform.example.com"} }'

RUN_ID=$(curl -s -X POST $PLATFORM_URL/k8s/terraform/runs -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" -d "{\"clusterId\":\"$CLUSTER_ID\"}" | jq -r .id)
curl -s -X PUT  $PLATFORM_URL/k8s/terraform/runs -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" -d "{\"id\":\"$RUN_ID\"}" >/dev/null
curl -s $PLATFORM_URL/k8s/terraform/runs/$RUN_ID -H "Authorization: Bearer $JWT" | jq '{status, result}'
```

When the run reports `succeeded`, `opentenant-acme-prod` exists with your chart installed in it. To give it a hostname too, add the DNS step from [DNS and ingress](#dns-and-ingress).

> **Tenant IDs become Kubernetes names.** The ID in `/platform/connect/:clusterId/:id` is used for the namespace (`<prefix><id>`), the Helm release and the Secret. Lowercase letters, digits and `-`; keep it short (Helm release names are limited to 53 chars; namespaces to 63 including the prefix). The API does not validate this yet.

---

## Core concepts

| Concept | What it is |
|---|---|
| **User** | An authenticated caller. Every cluster, run and tenant is scoped to the user ID in the JWT. |
| **Cluster** | A Kubernetes cluster registered with a kubeconfig. Stored in Vault and never returned by the API. |
| **Tenant** | One isolated instance on one cluster: a Vault record (`tenants/{userId}/{clusterId}/{tenantId}`) describing the chart, version, values and environment. |
| **DNS binding** | Optional `boundFQDN`/`boundPort`/`namespace`/`serviceName` on the tenant record. When set, the API exposes the tenant through an Ingress at that hostname and (optionally) advertises it in CoreDNS. Reconciled by `PUT /k8s/clusters/:cid/dns/tenants/:tid`, not by Terraform. |
| **Run** | A Terraform apply (or plan) that reconciles one user's tenant records for one cluster. Tracked in Postgres with a status and log stream. |

**One release = one instance.** Multi-tenancy lives in the deployment layer — another tenant is another release of the same chart in its own namespace. A credential change rolls only that tenant's pods.

**Desired state vs. actual state.** The API only edits Vault records. Nothing changes in the cluster until a run is started, which makes every deploy a plain `terraform apply` — reviewable with `planOnly`, repeatable, safe to re-run.

**One user, one cluster per run.** Every run is scoped to `tenants/{userId}/{clusterId}/`. Other users' tenants, and the same user's tenants on other clusters, are never read.

---

## API reference

All endpoints require `Authorization: Bearer <JWT>` unless marked otherwise. Interactive docs: `GET /api` (Swagger) and `GET /docs` (Scalar).

### Clusters

| Method | Endpoint | Description |
|---|---|---|
| POST   | `/k8s/clusters` | Register a cluster. Body `{ name, kubeconfig, endpoint? }`. Validates the kubeconfig and pings the API server; `valid` reports the result. |
| GET    | `/k8s/clusters` | List your clusters (kubeconfig omitted). |
| GET    | `/k8s/clusters/:clusterId` | Get one cluster. |
| DELETE | `/k8s/clusters/:clusterId` | Forget the cluster. Does **not** touch workloads. |

Kubeconfig rules: certs/keys must be embedded (`*-data`, not file paths); `exec`/`auth-provider` users are rejected unless `K8S_ALLOW_EXEC_PLUGINS=true`; a current context with a cluster and user is required.

### Tenants

| Method | Endpoint | Description |
|---|---|---|
| POST | `/platform/connect/:clusterId/:tenantId` | Create a tenant (idempotent). Body: `chartSource` (required), `chartVersion`, `defaultValues`, `env`, and optionally `boundFQDN`/`boundPort`. Returns `{ status, chartSource }`. |
| GET  | `/platform/tenant/:clusterId/:tenantId` | Read a tenant (credentials omitted). |
| PUT  | `/platform/tenant/:clusterId/:tenantId/:status` | Set `serviceStatus` to `on`/`off` in the record. |

Creating a tenant that already exists on that cluster returns the existing one unchanged. The same ID can exist on multiple clusters.

### DNS and ingress

Read endpoints require `k8s:r` or `dns:r` or `dns:*` or `admin`; write endpoints require `k8s:w` or `dns:w` or `dns:*` or `admin`.

| Method | Endpoint | Description |
|---|---|---|
| GET    | `/k8s/clusters/:cid/dns/status` | CoreDNS deployment / pods / Service ClusterIP. |
| POST   | `/k8s/clusters/:cid/dns/install` | Helm install/upgrade CoreDNS. Optional `clusterIP` preserves the kubelet's `--cluster-dns` address. |
| GET    | `/k8s/clusters/:cid/ingress/status` | ingress-nginx deployment / pods / LB address. |
| POST   | `/k8s/clusters/:cid/ingress/install` | Helm install/upgrade ingress-nginx. Optional `serviceType` = `LoadBalancer` (default) \| `NodePort` \| `ClusterIP`. |
| GET    | `/k8s/clusters/:cid/dns/tenants` | List every tenant on the cluster with its binding. |
| GET    | `/k8s/clusters/:cid/dns/tenants/:tid` | Read one tenant's binding. |
| PUT    | `/k8s/clusters/:cid/dns/tenants/:tid` | Persist `boundFQDN`/`boundPort` on the tenant record, upsert the tenant Ingress, patch CoreDNS `hosts`, and report `{ dns, ingress, boundFQDN, boundPort }`. |
| DELETE | `/k8s/clusters/:cid/dns/tenants/:tid` | Delete the Ingress, remove the CoreDNS entry, clear the binding on the tenant record. |

See [DNS and ingress](#dns-and-ingress) for the full semantics.

### Runs

A run is two steps: **create** it, then **start** it.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/k8s/terraform/runs` | Create a run in status `created`. Body `{ clusterId, imageTag?, planOnly?, title?, public? }`. |
| PUT  | `/k8s/terraform/runs` | Start a run. Body `{ id }`. Moves it to `queue` and enqueues the job. |
| GET  | `/k8s/terraform/runs` | List your runs. |
| GET  | `/k8s/terraform/runs/:runId` | `status`, `data` (request + tail of output), `result` (`exitCode`, `output`). |
| GET  | `/k8s/terraform/logs/:id?from=<ISO date>&direction=ASC\|DESC` | Log chunks, newer than `from`. Poll with the last timestamp you saw for a live tail. |

A run deploys only the calling user's tenants on the chosen cluster. A run is killed after 30 minutes. `planOnly: true` runs `terraform plan -detailed-exitcode`: 0 = no changes, 2 = changes pending, 1 = error.

### Configuration (`/conf`)

API-key based cluster/settings management. Optional — the hosting core doesn't need it.

| Method | Endpoint | Description |
|---|---|---|
| GET / POST | `/conf/charts` | Chart allow-list. |
| GET / POST | `/conf/settings` | Global settings (including `tenantPermissions`). |
| GET / POST | `/conf/hosts` | Host emails. |

### Cluster add-ons: ESO

| Method | Endpoint | Description |
|---|---|---|
| GET  | `/k8s/clusters/:cid/eso/status` | External Secrets Operator status + `ClusterSecretStore` readiness. |
| POST | `/k8s/clusters/:cid/eso/install` | Install ESO and (optionally) wire Vault Kubernetes auth. |

---

## DNS and ingress

The tenant record can carry an optional DNS binding: `boundFQDN`, `boundPort`, and optionally `namespace` (default `opentenant-<tenantId>`) and `serviceName` (default `<tenantId>`). When set, the platform exposes the tenant through an Ingress on the cluster's ingress-nginx at that hostname, and adds a matching `hosts` entry to CoreDNS so in-cluster lookups of `boundFQDN` resolve to the ingress-controller's load-balancer address.

```bash
# One-time per cluster: install ingress-nginx (skipped on clusters that already have it)
curl -X POST $PLATFORM_URL/k8s/clusters/$CLUSTER_ID/ingress/install \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"serviceType":"LoadBalancer"}'

# Per tenant: bind a hostname
curl -X PUT $PLATFORM_URL/k8s/clusters/$CLUSTER_ID/dns/tenants/acme-prod \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{"boundFQDN":"acme.example.com","boundPort":8080}'
# → {"dns":true,"ingress":true,"boundFQDN":"acme.example.com","boundPort":8080}
```

**What `PUT /dns/tenants/:tid` does, in order:**

1. **Writes the tenant record first.** `boundFQDN`, `boundPort`, `namespace`, `serviceName` are persisted to Vault. If the K8s steps below fail, the record is still updated and a re-`PUT` picks up where it left off.
2. **Upserts the Ingress** `tenant-<tenantId>` in the tenant namespace, class `nginx`, host `boundFQDN`, backend `serviceName:boundPort`.
3. **Patches CoreDNS.** Adds/refreshes `IP boundFQDN` inside the `hosts { … }` block. If the Corefile has `reload`, CoreDNS re-reads it; otherwise the deployment's pod template is bumped to force a rollout.
4. **Reports readiness** as `{dns, ingress}`.

`DELETE` reverses all four steps. The `PUT` is idempotent — rerun it any time to reconcile after an ingress upgrade or an LB address change.

**CoreDNS install is optional.** Every managed cluster (EKS, GKE, AKS, kubeadm) ships CoreDNS. The install endpoint is for the self-managed/restore case; if you use it on a managed cluster, pass `clusterIP` to keep `kube-dns` at the address the kubelet already points to (usually `10.96.0.10`), otherwise pod DNS breaks on the next node bootstrap.

**Terraform does not reconcile DNS.** The Ingress depends on the tenant's Service already existing, and there's no good way to signal "the LB has an address yet" through Terraform's reconcile loop. The API owns the DNS façade in front of the tenant; Terraform owns the workload. If you delete a tenant's namespace out from under the platform, the Ingress is gone but the binding remains — re-`PUT` after the next run.

---

## Authentication

The API trusts a Supabase Auth JWT: the guard validates the token against `SUPABASE_JWKS_URL` and uses `sub` as the user ID. For embedding: use Supabase Auth (hosted or self-hosted) as your identity provider, then call the API with the user's JWT (or your backend on their behalf). The user ID is the isolation key for clusters, runs and tenants.

`/k8s/*` and `/conf/*` also accept API keys in `Authorization: Bearer <key>` — that's what the `AuthGuard` reads. Keys are scoped to a user and a list of roles; see `POST /apikey` (body `{ expiration, roles }`).

---

## Cluster prerequisites

Per cluster, once. These belong to whoever administers the cluster and Vault; a deploy-time role can't enable auth methods.

**1. External Secrets Operator** (must serve `external-secrets.io/v1`):

```sh
helm upgrade --install external-secrets external-secrets/external-secrets \
  --namespace external-secrets --create-namespace --version 2.9.0 \
  --set installCRDs=true --wait
```

**2. Reloader** so pods roll when the tenant Secret changes:

```sh
helm install reloader stakater/reloader
```

**3. Vault policy + Kubernetes auth role for ESO:**

```sh
vault policy write opentenant-tenants - <<'HCL'
path "secret/data/tenants/*"     { capabilities = ["read", "list"] }
path "secret/metadata/tenants/*" { capabilities = ["read", "list"] }
HCL

vault write auth/kubernetes/role/external-secrets \
  bound_service_account_names=external-secrets \
  bound_service_account_namespaces=external-secrets \
  policies=opentenant-tenants ttl=1h
```

**4. `ClusterSecretStore`** named by `CLUSTER_SECRET_STORE_NAME` (default `vault-backend`), pointing at your Vault's KV v2 mount with the `kubernetes` auth method above.

> **Isolation caveat.** A `ClusterSecretStore` is usable from any namespace, and the policy above lets it read every tenant record. Anyone who can create `ExternalSecret` objects in the cluster can read every tenant's secrets. Restrict who can (RBAC or admission policy), or use per-tenant `SecretStore` objects.

**5. CoreDNS + ingress-nginx** — either already present (managed clusters) or `POST /k8s/clusters/:cid/{dns,ingress}/install`.

For a local kind cluster, `e2e/setup-kind.sh` does 1–5 for you.

---

## Configuration

Create `.env` from `.env.example`. There are five required groups:

| Group | Variables |
|---|---|
| Identity | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWKS_URL` |
| Platform DB | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` |
| Vault | `VAULT_URL` (with `/v1`), `VAULT_ADDR` (without `/v1`), `VAULT_TOKEN` |
| Service | `PLATFORM_HOST`, `WEBAPP_HOST`, `COOKIE_SECRET` (≥32 chars) |
| TF worker | `IS_TF_RUNNER=true`, `TF_MODULE_PATH=/app/tf`, `TF_WORK_DIR`, `IS_LOGS_RUNNER=true` on the logs worker |

Everything else (queue names, prefixes, S3 state, ESO store name, optional integrations) is documented inline in `.env.example`. Defaults are fine for dev.

**Three URLs, three clients.** `VAULT_URL` includes `/v1` and is used by the NestJS client; `VAULT_ADDR` omits `/v1` and is used by Terraform; the `ClusterSecretStore` URL must be reachable *from the cluster's pods* (for kind + a Docker Vault, that's the host IP, not `localhost`).

**Remote state** (recommended beyond dev): set `TF_STATE_S3_BUCKET` and the backend switches to S3 with native locking. The worker migrates local→S3 (or back) on the next run. State holds the tenant record contents — treat the bucket like a secrets store.

**Security note on `K8S_ALLOW_EXEC_PLUGINS`.** An `exec` block runs arbitrary commands inside the worker container, which has `VAULT_TOKEN` in its environment. Leave it off unless you trust everyone who can register clusters.

Full variable list and per-worker role table: see `.env.example` and `docker-compose.yml`.

---

## Mounting charts and the Terraform module

The `opentenant-tf` worker needs the Terraform module and any local charts on disk at `TF_MODULE_PATH` (default `/app/tf`):

```
tf/
├── main.tf
├── variables.tf
├── chart_values.auto.tfvars   (optional; applies cluster-wide values)
├── hello-world/           ← chartSource "./hello-world"
└── my-chart/              ← chartSource "./my-chart"
```

`chartSource` forms:

| Form | Example | Notes |
|---|---|---|
| OCI registry | `oci://ghcr.io/example/my-app-chart` | Works with `chartVersion`. Public registries only. |
| Local path | `./my-chart` | Relative to the work dir, which contains a copy of the module. |

**Chart contract.** Every release gets `tenant.name`, `existingSecret: <tenantId>-supabase` (use `envFrom: secretRef` to consume the whole record as env), `podAnnotations: { reloader.stakater.com/auto: "true" }`, and `image.tag` when a run is started with `imageTag`. Values merge order (later wins): tenant `defaultValues` → `chart_values` tfvars → platform-managed values. Every field of the tenant record lands as a key in the Secret, so adding a field needs no code change. The sample chart in `tf/hello-world` is the reference.

Docker Compose already mounts `./tf` at `/app/tf` (read-only) and `terraform-state` at `/app/.tf-runs` (must persist). To bake in instead, `COPY tf/ /app/tf/` in your Dockerfile.

---

## Running it

```bash
docker build . --tag=opentenant/platform
docker compose up
```

| Service | Role | Env |
|---|---|---|
| `opentenant-api` | REST API, Swagger, Scalar | publishes `PLATFORM_PORT` |
| `opentenant-tf` | Consumes `tf` queue, runs Terraform | `IS_TF_RUNNER=true`; mounts `./tf` + `terraform-state` |
| `opentenant-logs` | Consumes `logs` queue | `IS_LOGS_RUNNER=true` |
| `opentenant-vault` | **Dev-mode** Vault (in-memory, root token = `VAULT_TOKEN`) | do not use in production |

**Embedding.** Serve everything from one domain through a reverse proxy so your frontend avoids CORS:

```nginx
upstream platform { server ${PLATFORM_FQDN}; }
server {
    listen 80;
    location /platform/ { proxy_pass http://platform; }
    location /k8s/      { proxy_pass http://platform; }
    location /git/      { proxy_pass http://platform; }   # only if you use Git integrations
    location /api       { proxy_pass http://platform; }
    location /docs      { proxy_pass http://platform; }
}
```

`/git/webhook/*` must bypass any body-rewriting layer so signature verification sees the exact bytes the provider sent.

**Development:** `npm install && npm run start:dev`. Session middleware uses `secure: true` / `sameSite: 'none'`, so OAuth flows need HTTPS (a tunnel or TLS-terminating proxy).

---

## End-to-end tests

`e2e/` deploys a real tenant into a kind cluster. Designed to run in an **isolated GitHub Actions job**.

```
env.sh                 writes .env, creates the bucket + policies, builds the image, starts compose
e2e/run.sh
 ├─ setup-kind.sh      kind + ESO + static-token ClusterSecretStore
 ├─ setup-vault.sh     kv-v2 mount + read/list policy for tenants/*
 ├─ get-jwt.sh         creates/signs in the e2e user → JWT
 ├─ tenant.sh          local-chart tenant (./hello-world) — namespace, ExternalSecret, Secret, pod Ready
 └─ dns.sh             ingress-nginx install, per-tenant binding, curl through the FQDN (nginx body)
```

`dns.sh` uses `SUPABASE_FQDN` as `boundFQDN`, installs ingress-nginx, creates a tenant on a random port (`$RANDOM % 20000 + 20000`), binds it via `PUT /dns/tenants/:tid`, asserts the Ingress host + backend port, and finally curls `http://$SUPABASE_FQDN` looking for an nginx response body. Set `SUPABASE_FQDN` and `SUPABASE_PROJECT_ID` in `env.sh`.

The suite covers one user on one cluster. It does **not** yet prove isolation (a second user / second cluster whose tenants must not be deployed) — that's the most valuable next test.

---

## Repository layout

```
src/
├── app.module.ts     # TypeORM + pgmq + controllers + K8s/Dns/TF/Tenant modules
├── main.ts           # bootstrap, Swagger (/api), Scalar (/docs), session, CORS
├── config.ts         # env → typed config, Vault client, queue names
├── types.ts          # DTOs & shared interfaces (incl. DNS binding fields on tenants)
├── k8s/              # cluster registry + ESO service/controller
│   └── dns/          # CoreDNS/ingress install, per-tenant binding (controller/service)
├── tf/               # run API, queue processors, TerraformRunner, S3 state config
├── tenant/           # tenant creation (Helm / Supabase), optional Supabase Connect
├── git/  repo/       # optional Git integrations and migration pipelines
└── model/            # Users, TF, LogPiece
tf/
├── main.tf           # tenants in Vault → namespace + ExternalSecret + helm_release
├── variables.tf
└── hello-world/      # reference chart used by the e2e suite
e2e/                  # kind + Vault + ESO + DNS end-to-end scripts
docker-compose.yml    # api, tf worker, logs worker, dev Vault
```

---

## Known gaps

- **`/k8s/clusters/*` fires `helm` from the API.** Fine for one-off bootstrap; if you want it declarative, mirror the `/install` endpoints as Terraform resources and drop them.
- **DNS is reconciled only by `PUT /k8s/clusters/:cid/dns/tenants/:tid`.** A Terraform run does not re-apply the Ingress or the CoreDNS entry. If the tenant namespace is recreated out from under you, re-`PUT` after the run.
- **No `DELETE /platform/tenant/...`.** Tenants stay in Vault once created; the e2e reuses the same ID.
- **Tenant IDs are not validated.** They become namespace and Helm release names; see the note in Quick start.
- **`planOnly` non-zero exits are reported as `failed`.** A "changes pending" plan (exit 2) is indistinguishable from an error in the run result.
- **Git webhooks are WIP.** `/git/webhook/github` needs `rawBody: true` for HMAC verification and answers `400 Missing raw body` until then.
- **`/validator/pipeline/...` is unauthenticated.** Restrict it to internal traffic.
- **One run per cluster.** A second run on the same cluster is stopped by Terraform's state lock, not by the API.

---

## Optional integrations

The hosting core doesn't need any of these.

### Supabase Connect (Supabase-backed tenants)

If the calling user has linked a Supabase project via OAuth, `POST /platform/connect/:cid/:id` provisions a Supabase tenant instead of a plain one: a dedicated Postgres role in the user's project (grants on `public`), an optional `bootstrapSQL` template (`{{role}}`, `{{userId}}`, `{{projectId}}`, `{{database}}` are substituted), and a tenant record carrying `DB_*`, `SUPABASE_ANON_KEY`, `S3_*` and friends. Deployment is identical afterwards.

Endpoints: `GET /platform/connect` (start OAuth), `GET /platform/oauth2/callback`, `GET /platform/me`, `GET /platform/organizations`, `GET /platform/projects/:orgId`, `POST /platform/migration`.

Env: `SUPA_CONNECT_CLIENT_ID`, `SUPA_CONNECT_CLIENT_SECRET`, `TOKEN_EXPIRE_TIME`, `TENANT_WORKER_LOGIN`.

### Git connections and migration pipelines

Connect GitHub (OAuth + App installation tokens) or GitLab (SaaS or self-hosted), attach a repo/branch/path to a Supabase tenant, and apply every push as a migration through the Supabase Management API.

Endpoints: `GET /git/login/:provider/init?projectId=`, `GET /git/login/{github,gitlab}/…`, `GET /git/whoami?provider=`, `GET /git/:platform/repos`, `GET /git/:platform/repos/:repo/contents/*?ref=`, `POST /git/pipeline`, `POST /git/repo`, `GET/PUT/DELETE /git/pipeline/:projectId`, `GET /git/pipelines`, `POST /git/webhook/{github,gitlab}`.

Env: see `.env.example` under "Git integrations". The compose file mounts `./secrets/github-app.pem` at `/run/secrets/github-app.pem` — run `touch secrets/github-app.pem` first, or Docker creates a *directory* there and signing fails with `EISDIR`.

---

## License

MIT. See [LICENSE](LICENSE).

## Links

- Website: [opentenant.org](https://opentenant.org)
- GitHub: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Documentation: [platform.opentenant.org/docs](https://platform.opentenant.org/docs)
