# OpenTenant Platform

[![Helm](https://img.shields.io/badge/Helm-0F1689?style=for-the-badge&logo=helm&logoColor=white)](https://helm.sh)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)](https://kubernetes.io)
[![Terraform](https://img.shields.io/badge/Terraform-844FBA?style=for-the-badge&logo=terraform&logoColor=white)](https://www.terraform.io)
[![Vault](https://img.shields.io/badge/Vault-FFD700?style=for-the-badge&logo=vault&logoColor=black)](https://www.vaultproject.io/)
[![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

**An embeddable, out-of-the-box hosting backend.** Point it at a Helm chart and a Kubernetes cluster, and it gives every customer their own isolated, white-label instance, all through one REST API you can call from your own product.

- **Bring any chart.** Your own (mounted next to the Terraform module) or an OCI chart from a registry. A tenant is just `chartSource` + optional version and values.
- **Isolation by default.** One namespace, one Secret and one Helm release per tenant. Every run is scoped to one user and one cluster.
- **Secrets stay in Vault.** Tenant credentials and kubeconfigs live in Vault, never in application state, and kubeconfigs are write-only.
- **Zero-touch rotation.** Change a value in Vault and the tenant's pods roll automatically.
- **Declarative deploys.** The platform never talks to Helm or `kubectl` itself. It writes records to Vault and runs Terraform, which reconciles the cluster.
- **Remote state.** Terraform state can live in any S3-compatible bucket, with automatic local-to-S3 migration.
- **Embeddable.** Plain REST + OpenAPI. Put it behind your own domain and drive it from your backend or UI.

---

## Contents

- [How the pieces fit](#how-the-pieces-fit)
- [Quick start](#quick-start)
- [Core concepts](#core-concepts)
- [The stack in detail](#the-stack-in-detail): [Kubernetes](#kubernetes) · [Helm](#helm) · [Vault](#vault) · [Terraform](#terraform) · [Supabase](#supabase)
- [Mounting charts and the Terraform module](#mounting-charts-and-the-terraform-module)
- [Authentication](#authentication)
- [API reference](#api-reference)
- [Architecture](#architecture)
- [Cluster prerequisites](#cluster-prerequisites)
- [Configuration](#configuration)
- [Running it](#running-it)
- [End-to-end tests](#end-to-end-tests)
- [Repository layout](#repository-layout)
- [Known gaps](#known-gaps)
- [FFmpegLab tenant sync](#ffmpeglab-tenant-sync-deploytenant-sync)
- [Optional integrations](#optional-integrations)

---

## How the pieces fit

Each tool has exactly one job. The platform is the glue between them.

| Tool | Job here | Who talks to it |
|---|---|---|
| **Supabase** | Identity (JWTs, `auth.users`) and the Postgres database that holds run history, logs and the job queues (`pgmq`). Optionally also the *target* of a tenant (Supabase Connect). | API, workers |
| **Vault** | The source of truth. Holds tenant records, registered clusters' kubeconfigs and per-user sessions. | API (read/write), Terraform (read/list), External Secrets Operator (read) |
| **Terraform** | The reconciler. Lists tenant records in Vault and makes the cluster match them. | The `opentenant-tf` worker |
| **Kubernetes** | Where tenants run. One namespace per tenant. | Terraform (via the kubeconfig you registered) |
| **Helm** | Packages the tenant workload. Installed by Terraform's `helm_release`, one release per tenant. | Terraform (helm provider) |
| **External Secrets Operator** | Copies a tenant's Vault record into a Kubernetes Secret inside its namespace. | Lives in the cluster, reads Vault |
| **Reloader** | Restarts a tenant's pods when its Secret changes. | Lives in the cluster |

### The life of a tenant

```
1. POST /k8s/clusters                  kubeconfig ──▶ Vault  users/{user}/k8s-clusters/{id}
2. POST /platform/connect/:cluster/:id tenant record ─▶ Vault  tenants/{user}/{cluster}/{tenantId}
3. POST /k8s/terraform/runs            run row ──▶ Postgres (status: created)
4. PUT  /k8s/terraform/runs            job ──▶ pgmq "tf" queue (status: queue)
5. opentenant-tf worker picks the job up (status: running) and runs, in a per-(user, cluster) work dir:
       terraform init
       terraform apply
         ├─ data  vault_kv_secrets_list_v2   list tenants/{user}/{cluster}/ only
         ├─ data  vault_kv_secret_v2         read each record (chartSource, version, values)
         ├─ kubernetes_namespace             opentenant-<tenantId>
         ├─ kubernetes_manifest              ExternalSecret → Vault record
         └─ helm_release                     your chart, merged values
6. ESO materialises the Secret <tenantId>-supabase; the chart's pods consume it
7. stdout/stderr ──▶ pgmq "logs" queue ──▶ opentenant-logs worker ──▶ Postgres (poll via the logs endpoint)
8. Run finishes: status = succeeded | failed
```

Everything after step 4 is asynchronous, which is why the platform is split into three processes that share one image: `opentenant-api` (REST), `opentenant-tf` (runs Terraform) and `opentenant-logs` (persists log chunks). See [Running it](#running-it).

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

This starts the API on `:7001`, the Terraform and logs workers, and a **dev-mode** Vault on `:1234` (in-memory, root token). Swagger UI is at `/api` and the Scalar reference at `/docs`.

The database in `DB_*` must already contain the `pgmq` extension and the `tf` schema (see [Supabase](#supabase)). A local `supabase start` provides both.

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
curl -s -X POST $PLATFORM_URL/platform/connect/$CLUSTER_ID/acme-prod \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d '{
        "chartSource": "oci://ghcr.io/example/my-app-chart",
        "chartVersion": "1.4.0",
        "defaultValues": { "replicaCount": 2 },
        "env": { "PLATFORM_HOST": "https://platform.example.com" }
      }'

# Deploy: create the run, start it, poll it
RUN_ID=$(curl -s -X POST $PLATFORM_URL/k8s/terraform/runs \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d "{\"clusterId\":\"$CLUSTER_ID\"}" | jq -r .id)

curl -s -X PUT $PLATFORM_URL/k8s/terraform/runs \
  -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
  -d "{\"id\":\"$RUN_ID\"}" >/dev/null

curl -s $PLATFORM_URL/k8s/terraform/runs/$RUN_ID -H "Authorization: Bearer $JWT" | jq '{status, result}'
```

When the run reports `succeeded`, the namespace `opentenant-acme-prod` exists with your chart installed in it. The run deploys only the tenants stored for your user on that cluster.

To deploy a chart you ship yourself instead of one from a registry, mount it next to the Terraform module and use a relative path as the source (`"chartSource": "./my-chart"`). See [Mounting charts](#mounting-charts-and-the-terraform-module).

> **Tenant IDs become Kubernetes names.** The ID in `/platform/connect/:clusterId/:id` is used for the namespace (`<prefix><id>`), the Helm release and the Secret. Use lowercase letters, digits and `-` only, and keep it short (Helm release names are limited to 53 characters; namespaces to 63 including the prefix). The API does not validate this yet.

---

## Core concepts

| Concept | What it is |
|---|---|
| **User** | An authenticated caller. Every cluster, run and tenant is scoped to the user ID in the JWT. |
| **Cluster** | A Kubernetes cluster registered with a kubeconfig. Stored in Vault and never returned by the API. |
| **Tenant** | One isolated instance on one cluster: a record in Vault (`tenants/{userId}/{clusterId}/{tenantId}`) describing the chart, version, values and environment. |
| **Run** | A Terraform apply (or plan) that reconciles one user's tenant records for one cluster with that cluster. Tracked in Postgres with a status and a log stream. |

### One release = one instance

Multi-tenancy lives in the deployment layer. Another tenant means another release of the same chart in its own namespace, not a setting inside a running one. A credential change rolls only that tenant's pods, so the blast radius is one tenant.

### Desired state vs. actual state

The API only edits *desired state* (Vault records). Nothing changes in the cluster until a run is started. This makes every deploy a plain `terraform apply`: reviewable with `planOnly`, repeatable, and safe to re-run.

### One user, one cluster per run

Tenant records are stored under the cluster they belong to, and every run is given a `user_id` and a `cluster_id`, so the module lists only `tenants/{userId}/{clusterId}/`. Other users' tenants, and the same user's tenants on other clusters, are never read and never deployed by that run. A tenant belongs to exactly one cluster; to run it on two clusters, create it on both.

---

## The stack in detail

### Kubernetes

**What the platform needs from a cluster**

1. A reachable API server (the `opentenant-tf` container must be able to open `https://<api-server>`).
2. A kubeconfig whose identity can create namespaces, create `ExternalSecret` objects and install Helm releases. In practice that is `cluster-admin`, or a role scoped to namespaces matching `NAMESPACE_PREFIX*` plus the CRDs.
3. The in-cluster prerequisites: External Secrets Operator, a `ClusterSecretStore`, Reloader ([details](#cluster-prerequisites)).

**Registering a cluster**

`POST /k8s/clusters` parses the kubeconfig, pings the API server (10 s timeout, `GET /version`) and stores the record in Vault. `valid` and `serverVersion` report the ping. A run on an invalid cluster is rejected (`cluster_invalid`).

Kubeconfig rules, enforced at registration:

| Rule | Why |
|---|---|
| Certificates and keys must be **embedded** (`*-data`), never file paths | The kubeconfig is written into a work dir inside another container, where those paths do not exist. |
| `exec` / `auth-provider` users are rejected unless `K8S_ALLOW_EXEC_PLUGINS=true` | An `exec` block runs arbitrary commands inside the worker, which holds `VAULT_TOKEN`. |
| A current context with a cluster and a user is required | Needed to derive the endpoint and to authenticate. |

For managed clusters (EKS/GKE/AKS) that normally use exec plugins, create a service account and a token-based kubeconfig instead of enabling exec plugins.

**What a tenant looks like in the cluster**

```
Namespace  opentenant-<tenantId>          labels: opentenant.io/tenant, opentenant.io/user
├── ExternalSecret  <tenantId>-supabase   → pulls tenants/<user>/<cluster>/<tenantId> from Vault
├── Secret          <tenantId>-supabase   (created by ESO, refreshed every secret_refresh_interval)
└── Helm release    <tenantId>            your chart; pods get the Secret and a Reloader annotation
```

Deleting a tenant's Vault record and re-running Terraform removes its namespace and release. Deleting the *cluster* in the API only forgets the kubeconfig; it does not touch workloads.

### Helm

**How charts are installed**

Terraform's `helm_release` installs one release per tenant. The release name is the tenant ID, the namespace is `<NAMESPACE_PREFIX><tenantId>`, and the install is `atomic` with `cleanup_on_fail` and a 300 s timeout: a failed install rolls back instead of leaving a half-deployed tenant.

**What `chartSource` can be**

The module passes `chartSource` straight to `helm_release.chart` and sets no `repository`, so two forms work out of the box:

| Form | Example | Notes |
|---|---|---|
| OCI registry | `oci://ghcr.io/example/my-app-chart` | Works with `chartVersion`. Public registries only (no registry login is configured yet). |
| Local path | `./my-chart` | Relative to the Terraform work dir. The chart has to be mounted with the module, see [below](#mounting-charts-and-the-terraform-module). |

Classic HTTP repositories (`https://charts.example.com`) need one extra field in the module; see [Using an HTTP chart repository](#using-an-http-chart-repository).

**The chart contract**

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

Values are merged in this order, later wins:

1. the tenant's `defaultValues` (from the Vault record),
2. the module's `chart_values` variable (cluster-wide),
3. the platform-managed values above.

Every field of the tenant record (including everything you pass in `env`) lands as a key in the Secret `<tenantId>-supabase`. No variable name is hardcoded in the platform, so adding a field needs no code change. Ingress, domains and TLS are the chart's responsibility.

**A minimal compatible chart**

```
my-chart/
├── Chart.yaml
├── values.yaml
└── templates/
    └── deployment.yaml
```

```yaml
# values.yaml: defaults the platform overrides
tenant:
  name: ""
existingSecret: ""
podAnnotations: {}
image:
  repository: ghcr.io/example/my-app
  tag: latest
replicaCount: 1
```

```yaml
# templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Values.tenant.name }}-app
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels: { app: {{ .Values.tenant.name }}-app }
  template:
    metadata:
      labels: { app: {{ .Values.tenant.name }}-app }
      annotations:
        {{- toYaml .Values.podAnnotations | nindent 8 }}
    spec:
      containers:
        - name: app
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          envFrom:
            - secretRef:
                name: {{ .Values.existingSecret }}
```

Two things matter: `envFrom` with `existingSecret` (so every record field becomes an environment variable) and passing `podAnnotations` through (so Reloader can see the opt-in). The sample chart in `tf/hello-world` is the reference used by the e2e suite.

**Upgrades and image tags**

Starting a run with `imageTag` sets `image.tag` on **every** tenant. Changing a tenant's `chartVersion` or `defaultValues` in Vault and re-running does a normal `helm upgrade`.

### Vault

Vault is the platform's only persistent store for secrets and desired state. It uses a **kv-v2** mount (default `secret`).

**Layout**

| Path | Content | Written by |
|---|---|---|
| `tenants/{userId}/{clusterId}/{tenantId}` | Tenant record | API; read by Terraform and ESO |
| `users/{userId}/k8s-clusters/{clusterId}` | Cluster record including the kubeconfig (never returned by the API) | API |
| `users/{userId}/session`, `users/{userId}/key` | Supabase Connect session and tenant service key | API |
| `users/{userId}/{github,gitlab}-session`, `users/{userId}/github-installation` | Git provider sessions | API |
| `pipelines/{userId}/…`, `pipelines/repoIndex/…` | Git pipeline configs and repo index | API |

Run status and logs are **not** in Vault; they live in Postgres.

**Three clients, three URLs**

The same Vault is reached from three places, and each may need a different address:

| Variable | Used by | Example | Notes |
|---|---|---|---|
| `VAULT_URL` | The NestJS client | `https://vault.example.com/v1` | **Includes `/v1`.** |
| `VAULT_ADDR` | Terraform's vault provider | `https://vault.example.com` | No `/v1`. |
| `server:` in the `ClusterSecretStore` | ESO, inside the cluster | `https://vault.example.com` | Must be reachable *from the cluster's pods*. For kind + a Docker Vault this is the host IP, not `localhost`. The e2e suite exposes it as `VAULT_URL_CLUSTER`. |

**Policies**

The platform's token needs read/write on its own paths and Terraform needs read/list on tenants. A starting policy for the platform:

```hcl
path "secret/data/tenants/*"     { capabilities = ["create", "read", "update", "delete"] }
path "secret/metadata/tenants/*" { capabilities = ["read", "list", "delete"] }
path "secret/data/users/*"       { capabilities = ["create", "read", "update", "delete"] }
path "secret/metadata/users/*"   { capabilities = ["read", "list", "delete"] }
path "secret/data/pipelines/*"     { capabilities = ["create", "read", "update", "delete"] }
path "secret/metadata/pipelines/*" { capabilities = ["read", "list", "delete"] }
```

Today the same `VAULT_TOKEN` is passed to Terraform, so it carries all of the above. See [Known gaps](#known-gaps).

**Tenant record shape**

```json
{
  "id": "acme-prod",
  "name": "oci://ghcr.io/example/my-app-chart",
  "user": "<userId>",
  "clusterId": "<clusterId>",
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

**Rotation loop**

Change a value in Vault → ESO refreshes the Secret (within `secret_refresh_interval`, default 5 min) → Reloader sees the change → only that tenant's pods roll. No Terraform run needed.

### Terraform

**The module (`tf/`)**

| File | Content |
|---|---|
| `main.tf` | Providers (`vault`, `kubernetes`, `helm`), tenant discovery from Vault, and the three per-tenant resources |
| `variables.tf` | Inputs (see [Terraform module variables](#terraform-module-variables)) |
| `hello-world/` | Sample chart used by the e2e suite |

Requirements: Terraform ≥ 1.8; providers `hashicorp/vault ~> 5.0`, `hashicorp/kubernetes ~> 3.0`, `hashicorp/helm ~> 3.0`.

Discovery lists a single folder, `tenants/<user_id>/<cluster_id>/`, then does one `vault_kv_secret_v2` read per tenant. Sub-folders are skipped. `for_each` maps are built only from non-sensitive IDs and paths; record contents are read through a separate map, so secrets never become resource keys. `user_id` and `cluster_id` are validated (`^[A-Za-z0-9_-]+$`) because they become Vault path segments.

**How the worker runs it**

For each job the `opentenant-tf` worker:

1. Creates `TF_WORK_DIR/{userId}/{clusterId}` (`0700`) and copies `TF_MODULE_PATH` into it. `.terraform*`, `*.tfstate` and `*.tfstate.backup` are never overwritten, so provider downloads and local state persist.
2. Writes the cluster kubeconfig to `.kubeconfig` in that directory (`0600`).
3. Builds the environment **from scratch** (nothing from the worker's own environment leaks through, apart from `AWS_*` when S3 state is on).
4. Runs `terraform init`, then `apply -auto-approve` (or `plan -detailed-exitcode` with `planOnly`). Timeout: 30 minutes, then `SIGKILL`.
5. Streams every output chunk to the logs queue and keeps the last 64 KiB in the run record.

Variables the runner injects (all as `TF_VAR_*` unless noted):

| Variable | Source |
|---|---|
| `kubeconfig_path` (also `KUBECONFIG`) | Per-run `.kubeconfig` |
| `user_id`, `cluster_id` | The job's user and the registered cluster's ID |
| `vault_address`, `vault_token` | `VAULT_ADDR`, `VAULT_TOKEN` |
| `tenant_mount`, `tenant_prefix` | `TENANT_MOUNT`, `TENANT_PREFIX` |
| `namespace_prefix` | `NAMESPACE_PREFIX` |
| `cluster_secret_store_name` | `CLUSTER_SECRET_STORE_NAME` |
| `image_tag` | `imageTag` from the run request |
| `TF_IN_AUTOMATION`, `TF_INPUT=0`, `TF_CLI_ARGS=-no-color` | Fixed |

A custom module must declare the variables it wants; undeclared `TF_VAR_*` values are ignored.

**Network access the worker needs**

Terraform registry (providers, unless pre-seeded into `TF_PLUGIN_CACHE_DIR`), the cluster's API server, Vault, any OCI registry you pull charts from, and the S3 endpoint if remote state is on. The worker joins both compose networks so it can reach Vault and the outside world.

**State**

State is per `(user, cluster)` pair. Two backends:

| Backend | When | Where |
|---|---|---|
| Local (default) | `TF_STATE_S3_BUCKET` unset | `TF_WORK_DIR/{userId}/{clusterId}/terraform.tfstate` on the `terraform-state` volume. **The volume must persist.** |
| S3 | `TF_STATE_S3_BUCKET` set | `s3://<bucket>/<prefix>/<clusterId>/terraform.tfstate`, with S3-native locking |

```bash
TF_STATE_S3_BUCKET=opentenant-state       # enables the backend
TF_STATE_S3_REGION=us-east-1              # default
TF_STATE_S3_PREFIX=opentenant             # default
TF_STATE_S3_ENDPOINT=https://minio:9000   # S3-compatible stores (MinIO, R2, Ceph); also switches on path-style + skip_* flags
TF_STATE_S3_USE_LOCKFILE=true             # default; needs Terraform >= 1.10
TF_STATE_S3_SKIP_CHECKSUM=false           # "true" for stores that reject the newer checksums
TF_STATE_S3_ACCESS_KEY=…                  # static credentials; otherwise AWS_* / IRSA / instance profile
TF_STATE_S3_SECRET_KEY=…
```

The runner records the active backend in `.opentenant-backend` inside the work dir. If the backend changes between runs (local → S3 or back), it runs `terraform init -migrate-state -force-copy` once, so existing state is carried over instead of Terraform starting from scratch and trying to re-create every tenant.

> **State holds secrets.** The module reads tenant records through data sources, and Terraform stores data-source results in state, including credentials in those records. Encrypt the bucket, restrict access to it, and treat the local volume like a secrets store.

**Migrating from the flat layout**

Earlier versions stored records at `tenants/<userId>/<tenantId>`. A run now lists `tenants/<userId>/<clusterId>/`, so unmigrated records look like zero tenants and Terraform would plan to **destroy everything in state**. Move the records first, then confirm with a `planOnly` run that nothing is destroyed:

```bash
U=<userId>; C=<clusterId>     # a user with several clusters must pick one per tenant
for T in $(vault kv list -format=json secret/tenants/$U | jq -r '.[] | select(endswith("/") | not)'); do
  vault kv get -format=json secret/tenants/$U/$T \
    | jq --arg c "$C" '.data.data + {clusterId: $c}' \
    | vault kv put secret/tenants/$U/$C/$T -
done
# after a clean plan:  vault kv metadata delete secret/tenants/$U/<tenantId>
```

The ExternalSecret source key follows the new path on the next run, and resource addresses (keyed by tenant ID) do not change.

**Plan-only runs**

`planOnly: true` runs `terraform plan -detailed-exitcode`: exit 0 = no changes, 2 = changes pending, 1 = error. See [Known gaps](#known-gaps) for how non-zero codes are reported.

**Cluster-wide chart values**

The `chart_values` variable is not settable through the API. To apply values to every tenant, add an auto-loaded tfvars file to the mounted module:

```hcl
# tf/chart_values.auto.tfvars
chart_values = {
  resources = { limits = { memory = "512Mi" } }
}
```

Terraform loads `*.auto.tfvars` from the work dir, and the file is copied there with the rest of the module.

**Using an HTTP chart repository**

Because `env` fields are merged into the tenant record, you can carry a repository URL without any API change:

```jsonc
// POST /platform/connect/<clusterId>/acme-prod
{
  "chartSource": "my-app",
  "chartVersion": "2.3.1",
  "env": { "chartRepository": "https://charts.example.com" }
}
```

and read it in `tf/main.tf`:

```hcl
# in local.tenant_data
chart_repository = try(data.vault_kv_secret_v2.tenant[project_id].data["chartRepository"], null)

# in helm_release.tenant
repository = local.tenant_data[each.key].chart_repository
```

### Supabase

Supabase plays up to three roles. Only the first two are required.

**1. Identity.** The API validates every request's Supabase JWT against `SUPABASE_JWKS_URL` (the `withSupabase` guard) and uses the `sub` claim as the user ID. For OAuth login flows it also creates users with the service-role client (`supabaseAdmin`). See [Authentication](#authentication).

**2. The platform database.** `DB_*` points at a Postgres database (a Supabase project works well) that the platform uses for more than `auth.users`:

| What | Where | Used for |
|---|---|---|
| `auth.users` | `auth` schema | Looking up users by email during OAuth flows |
| `tf` schema | tables mapped by the `TF` and `LogPiece` entities | Run records and log chunks. `synchronize` is off, so the tables must already exist |
| `pgmq` queues | `pgmq` schema | Job queues named by `TF_QUEUE` (`tf`), `LOGS_QUEUE` (`logs`) and `TASK_QUEUE` (`task`) |

The `pgmq` extension must be installed in that database. The queues are registered at startup by `nestjs-pgmq`. A local `supabase start` (used by the e2e suite on port `54322`) has all of this.

**3. Supabase Connect (optional).** If the calling user has linked a Supabase project via OAuth, `POST /platform/connect/:clusterId/:id` provisions a *Supabase tenant*: a dedicated Postgres role in the user's own project (grants on the `public` schema), an optional `bootstrapSQL` template, and a tenant record carrying `DB_*`, `SUPABASE_ANON_KEY`, `S3_*` and friends. From that point the deployment path is identical: record in Vault → Terraform → namespace + ExternalSecret + Helm release. If that path throws (for example, the user has no Connect session), the API silently falls back to a plain Helm tenant, which is exactly what you want for pure hosting. Details in [Optional integrations](#optional-integrations).

---

## Mounting charts and the Terraform module

Two things have to be available to the `opentenant-tf` worker: the **Terraform module** and any **local charts**. Both live under `TF_MODULE_PATH` (default `/app/tf`), because the runner copies that whole directory into each work dir.

```
tf/                        ← mounted at /app/tf (read-only)
├── main.tf
├── variables.tf
├── chart_values.auto.tfvars   (optional)
├── hello-world/           ← a chart: chartSource "./hello-world"
└── my-chart/              ← your chart: chartSource "./my-chart"
```

### Docker Compose (default)

```yaml
opentenant-tf:
  image: opentenant/platform
  environment:
    - IS_TF_RUNNER=true
    - TF_MODULE_PATH=/app/tf
    - TF_WORK_DIR=/app/.tf-runs
    - TF_PLUGIN_CACHE_DIR=/app/.tf-runs/.plugins
  volumes:
    - ./tf:/app/tf:ro                 # module + local charts, read-only
    - terraform-state:/app/.tf-runs   # state + provider cache, must persist
```

- The module is mounted **read-only**; the runner only ever copies it.
- `terraform-state` must survive restarts (or use S3 state). Without state, every apply tries to re-create every tenant.
- Only the `opentenant-tf` service needs these mounts. The API and logs containers do not run Terraform.

### Baked into the image

For immutable deployments, copy the module and charts in at build time instead of bind-mounting:

```dockerfile
FROM opentenant/platform
COPY tf/ /app/tf/
ENV TF_MODULE_PATH=/app/tf
```

The image must contain the `terraform` binary either way.

### On Kubernetes

If you run the platform itself on Kubernetes, ship the module the same way: bake it into the image, or mount it from a ConfigMap/initContainer at `/app/tf`, and back `/app/.tf-runs` with a PersistentVolumeClaim (or use S3 state and an `emptyDir`).

### Rules to remember

- **Chart sources starting with `./` are relative to the work dir**, which contains a copy of the module, so `./my-chart` resolves to `tf/my-chart/`.
- **Removed files are not cleaned up.** The runner copies over the work dir but never deletes from it. If you remove a chart or file from `tf/`, an old copy stays in existing work dirs until you delete `TF_WORK_DIR/{userId}/{clusterId}` (keep the state and `.terraform*`).
- **Changes to the module apply on the next run.** No restart needed with a bind mount; with a baked image, redeploy.
- **Replacing the module entirely** is supported as long as it declares the variables you need from the [injected set](#terraform) and keeps reading tenants from Vault, scoped to `user_id` and `cluster_id`.
- **Private registries** are not configured. For an OCI chart behind auth, add a `registry` block to the helm provider in `main.tf` or mount the chart locally.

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

### Tenants

| Method | Endpoint | Description |
|---|---|---|
| POST | `/platform/connect/:clusterId/:tenantId` | Create a tenant on a cluster (idempotent). Body: `chartSource` (required), `chartVersion`, `defaultValues`, `env`. Returns `{ status, chartSource }`. |
| GET | `/platform/tenant/:clusterId/:tenantId` | Read a tenant (credentials omitted). |
| PUT | `/platform/tenant/:clusterId/:tenantId/:status` | Set `serviceStatus` to `on` or `off` in the record. See [Known gaps](#known-gaps). |

Creating a tenant that already exists on that cluster returns the existing one (`status` and `chartSource`) without changes. The same tenant ID can exist on different clusters.

### Runs

A run is two steps: **create** it, then **start** it.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/k8s/terraform/runs` | Create a run in status `created`. Body `{ clusterId, imageTag?, planOnly?, title?, public? }`. |
| PUT | `/k8s/terraform/runs` | Start a run. Body `{ id }`. Moves it to `queue` and enqueues the job. |
| GET | `/k8s/terraform/runs` | List your runs. |
| GET | `/k8s/terraform/runs/:runId` | `status` (`created` → `queue` → `running` → `succeeded` / `failed`), `data` (request + tail of output) and `result` (`exitCode`, `output`). |
| GET | `/k8s/terraform/logs/:id?from=<ISO date>&direction=ASC\|DESC` | Log chunks for a run, newer than `from`. Poll with the last timestamp you saw for a live tail. |

A run deploys only the calling user's tenants on the chosen cluster (`tenants/<user>/<cluster>/`). Only one active run per cluster is intended; a second run on the same cluster is also stopped by Terraform's state lock. A run is killed after 30 minutes.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  opentenant-api  (NestJS, REST)                                      │
│  @UseGuards(withSupabase) – validates the JWT, injects userClaims    │
│                                                                      │
│  K8sController      /k8s/clusters                                    │
│  TFController       /k8s/terraform/runs, /k8s/terraform/logs         │
│  TenantController   /platform/connect, /platform/tenant              │
│  Optional:          Supabase Connect · Git pipelines · webhooks      │
└───────┬─────────────────────────────┬────────────────────────────────┘
        │ kv-v2                       │ SQL + pgmq
        ▼                             ▼
┌───────────────────────┐   ┌──────────────────────────────────────────┐
│ HashiCorp Vault       │   │ Postgres (Supabase)                      │
│ tenants/{u}/{c}/{t}   │   │ tf.* run rows + log pieces               │
│ users/{u}/k8s-clusters│   │ pgmq queues: tf · logs · task            │
└───────▲───────────────┘   └───────┬──────────────────────┬───────────┘
        │ list + read               │ job "tf"             │ job "logs"
        │                           ▼                      ▼
        │                 ┌───────────────────┐   ┌───────────────────┐
        └─────────────────│ opentenant-tf     │   │ opentenant-logs   │
                          │ TerraformRunner   │──▶│ writes log pieces │
                          │ (spawns terraform)│   └───────────────────┘
                          └─────────┬─────────┘
                                    │ apply (kubeconfig)
                                    ▼
┌──────────────────────────────────────────────────────────────────────┐
│     Kubernetes: Namespace + ExternalSecret + Helm release per tenant │
│     ESO ─▶ Secret ─▶ Reloader ─▶ pods roll on change                 │
└──────────────────────────────────────────────────────────────────────┘
```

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
      server: https://vault.example.com   # no trailing slash; must be reachable from the cluster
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

> **Isolation caveat.** A `ClusterSecretStore` is usable from any namespace, and the policy above lets it read every tenant record. Anyone who can create `ExternalSecret` objects in the cluster can read every tenant's secrets. Restrict who can create them (RBAC or an admission policy), or use per-tenant `SecretStore` objects and Vault roles if you share the cluster with untrusted workloads.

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

---

## Configuration

Create a `.env` file in the root. The first five groups are all the hosting core needs.

```bash
# 1. Identity: the Supabase project whose JWTs the API trusts
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key
SUPABASE_SECRET_KEY=your_service_role_key
SUPABASE_JWKS_URL=https://your-project.supabase.co/auth/v1/.well-known/jwks.json

# 2. Platform database (auth.users, tf.* tables, pgmq queues)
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

# 5. Terraform runner (opentenant-tf only)
IS_TF_RUNNER=true
TF_MODULE_PATH=/app/tf                          # required to start a run
TF_WORK_DIR=/app/.tf-runs                       # state + per-(user,cluster) work dirs
TF_PLUGIN_CACHE_DIR=/app/.tf-runs/.plugins      # shared provider cache
TENANT_MOUNT=secret
TENANT_PREFIX=tenants
NAMESPACE_PREFIX=opentenant-                    # namespace = <prefix><tenantId>
CLUSTER_SECRET_STORE_NAME=vault-backend
# K8S_ALLOW_EXEC_PLUGINS=true                   # see the security note below

# 6. Remote Terraform state (optional, recommended beyond development)
# TF_STATE_S3_BUCKET=opentenant-state
# TF_STATE_S3_REGION=us-east-1
# TF_STATE_S3_ENDPOINT=                         # S3-compatible stores only
# TF_STATE_S3_ACCESS_KEY= / TF_STATE_S3_SECRET_KEY=
```

| Variable | Purpose | Required |
|---|---|---|
| `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY` / `SUPABASE_JWKS_URL` | Identity provider for JWT validation | ✅ Yes |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | Postgres for `auth.users`, run records, logs and `pgmq` queues | ✅ Yes |
| `VAULT_URL` | Vault API base **including `/v1`** | ✅ Yes |
| `VAULT_ADDR` | Vault base address, passed to Terraform | ✅ Yes |
| `VAULT_TOKEN` | Vault token. Also handed to Terraform runs | ✅ Yes |
| `PLATFORM_HOST` / `WEBAPP_HOST` | Public URLs of the API and your frontend | ✅ Yes |
| `PLATFORM_PORT` | Listen port (default 7001) | ❌ Optional |
| `COOKIE_SECRET` | Session cookie signing secret | ✅ Yes |
| `IS_TF_RUNNER` | Run the Terraform queue processor in this process | ✅ On the tf worker |
| `IS_LOGS_RUNNER` | Run the log-persisting queue processor in this process | ✅ On the logs worker |
| `TF_QUEUE` / `LOGS_QUEUE` / `TASK_QUEUE` | Queue names (defaults `tf`, `logs`, `task`) | ❌ Optional |
| `TF_MODULE_PATH` | Directory containing the Terraform module (and local charts) | ✅ On the tf worker |
| `TF_WORK_DIR` | Run directories and local state (default `./.tf-runs`) | ❌ Optional |
| `TF_PLUGIN_CACHE_DIR` | Shared provider plugin cache | ❌ Optional |
| `TF_STATE_S3_*` | Remote state, see [State](#terraform) | ❌ Optional |
| `TENANT_MOUNT` / `TENANT_PREFIX` | Where tenants live in Vault (defaults `secret`, `tenants`) | ❌ Optional |
| `NAMESPACE_PREFIX` | Namespace prefix (default `opentenant-`) | ❌ Optional |
| `CLUSTER_SECRET_STORE_NAME` | ESO store name (default `vault-backend`) | ❌ Optional |
| `K8S_ALLOW_EXEC_PLUGINS` | Accept kubeconfigs with `exec`/`auth-provider` (EKS/GKE/AKS) | ❌ Optional |

Variables for the optional integrations (Supabase Connect, GitHub, GitLab) are listed in [Optional integrations](#optional-integrations).

> **Security note on `K8S_ALLOW_EXEC_PLUGINS`.** An `exec` block lets a kubeconfig run arbitrary commands inside the worker container, which has `VAULT_TOKEN` in its environment. Leave it off unless you trust everyone who can register clusters.

### Terraform module variables

The runner sets these from the environment; you rarely touch them directly.

| Variable | Default | Description |
|---|---|---|
| `vault_address` / `vault_token` | n/a | From `VAULT_ADDR` / `VAULT_TOKEN` |
| `kubeconfig_path` | n/a | The per-run `.kubeconfig` file |
| `user_id` / `cluster_id` | n/a (required) | Scope of the run: only `tenants/<user_id>/<cluster_id>/` is applied |
| `tenant_mount` / `tenant_prefix` | `secret` / `tenants` | Where to list tenants |
| `namespace_prefix` | `opentenant-` | Namespace prefix |
| `cluster_secret_store_name` | `vault-backend` | ESO store to reference |
| `secret_refresh_interval` | `5m` | How often ESO re-reads the record |
| `chart_values` | `{}` | Extra values for every tenant (set via an `*.auto.tfvars` file) |
| `image_tag` | `""` | Image tag for every tenant; empty keeps the chart default |

Notes: `kubernetes_manifest` contacts the cluster at **plan** time, so the ExternalSecret CRD must already be installed. `vault_kv_secret_v2` emits a deprecation warning in favour of the ephemeral resource; that variant can't feed `for_each`, so the warning is expected for now (the e2e log shows it five times).

---

## Running it

### Docker Compose

```bash
docker build . --tag=opentenant/platform
docker compose up
```

One image, three roles, selected by environment:

| Service | Role | Notable settings |
|---|---|---|
| `opentenant-api` | REST API, Swagger, Scalar | Publishes `PLATFORM_PORT`. Holds the Git/Supabase Connect variables. |
| `opentenant-tf` | Consumes the `tf` queue and runs Terraform | `IS_TF_RUNNER=true`, mounts `./tf` and `terraform-state`, both networks |
| `opentenant-logs` | Consumes the `logs` queue and writes log pieces | `IS_LOGS_RUNNER=true` |
| `opentenant-vault` | **Dev-mode** Vault (in-memory, root token = `VAULT_TOKEN`, port `1234`) with a health check the other services wait on | Uncomment the volumes in the compose file for persistence. Do not use dev mode in production. |

Networks: an `isolated` internal network and a `public` bridge; the Terraform worker and Vault join both. The `terraform-state` volume **must persist** (see [Mounting](#mounting-charts-and-the-terraform-module)).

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
env.sh                 sets env, writes .env, creates the bucket + policies, installs the vault CLI,
                       builds the image, starts compose
e2e/run.sh
 ├─ setup-kind.sh      kind cluster + External Secrets Operator + static-token ClusterSecretStore
 ├─ setup-vault.sh     kv-v2 mount + read/list policy for tenants/*
 ├─ get-jwt.sh         creates/signs in the e2e user → JWT
 └─ tenant.sh          the test
```

`env.sh` points the platform at a local Supabase stack (Postgres on `54322`, API on `54321`), reuses its storage as the S3 backend for Terraform state, and sets `apiServerAddress` for kind to the host IP so the worker container can reach the cluster.

`tenant.sh` registers the kind cluster, creates a tenant on it with `POST /platform/connect/:clusterId/:id` using the sample chart in `tf/hello-world` (`chartSource: ./hello-world`, which exercises the local-chart mount), reads it back with `GET /platform/tenant/:clusterId/:id`, creates and starts a Terraform run and polls it, then checks the namespace, the `ExternalSecret`, the Secret that ESO materialised, and that the pod is Ready. Because the e2e user has no Supabase Connect session, tenant creation takes the Helm fallback path. The run takes from seconds to a couple of minutes, depending mostly on how long the `helm_release` waits for the pod.

The suite covers one user on one cluster. It does not yet prove isolation (a second user, or a second cluster, whose tenants must *not* be deployed); that is the most valuable test to add next.

The e2e store authenticates to Vault with a **static root token** in a Secret (dev Vault only); production should use the Kubernetes auth method above. ESO is pinned through `ESO_VERSION` in `setup-kind.sh`; any chart that serves `external-secrets.io/v1` works.

---

## Repository layout

```
src/
├── app.module.ts          # TypeORM + pgmq queues + controllers + K8s/TF/Tenant modules
├── main.ts                # bootstrap, Swagger (/api), Scalar (/docs), session, CORS
├── config.ts              # env → typed config, Vault client, queue names and runner flags
├── types.ts               # DTOs & shared interfaces
├── utils.ts               # credential helpers, bootstrap templating
├── k8s/                   # cluster registry (kubeconfig validation, Vault storage)
├── tf/                    # run API, queue processors, TerraformRunner, S3 state config
├── tenant/                # tenant creation (Helm / Supabase), optional Supabase Connect
├── git/  repo/            # optional Git integrations and migration pipelines
└── model/                 # Users (auth.users), TF (tf schema), LogPiece
tf/
├── main.tf                # tenants in Vault → namespace + ExternalSecret + helm_release
├── variables.tf
└── hello-world/           # sample chart used by the e2e suite
e2e/                       # kind + Vault + ESO end-to-end scripts
deploy/tenant-sync/        # FFmpegLab tenant sync as an in-cluster CronJob
docker-compose.yml         # api, tf worker, logs worker, dev Vault
```


## FFmpegLab tenant sync (`deploy/tenant-sync/`)

An in-cluster alternative to the `opentenant-tf` worker for FFmpegLab: a CronJob runs Terraform against the Vault registry on a schedule instead of per API run. Every record at `secret/tenants/<userId>/<projectId>` becomes a namespace `ffmpeglab-<projectId>`, an `ExternalSecret` and a Helm release of the FFmpegLab chart; removing the record tears all three down on the next run.

```
Vault registry ──list──▶ tenant sync (CronJob) ──creates──▶ namespace · ExternalSecret · helm release
      │                                                              │
      └──────────── ESO reads the record ──▶ Secret ◀── Reloader watches, rolls on change
```

Terraform only lists the registry. It never reads a record, so no credential value reaches Terraform state: the state holds paths, names and chart values. ESO fetches the record inside the cluster, and a rotation reaches the pods within `secret_refresh_interval` without the sync running.

### Prerequisites

1. **ESO, the `ClusterSecretStore` and Reloader**, as in [Cluster prerequisites](#cluster-prerequisites). Terraform plans against the `ExternalSecret` CRD, so ESO must exist first.
2. **A Vault role for the sync** that can list the registry and nothing more:

   ```sh
   vault policy write tenant-sync - <<'HCL'
   path "secret/metadata/tenants"   { capabilities = ["list"] }
   path "secret/metadata/tenants/*" { capabilities = ["list"] }
   HCL

   vault write auth/kubernetes/role/tenant-sync \
     bound_service_account_names=tenant-sync \
     bound_service_account_namespaces=platform-system \
     policies=tenant-sync \
     ttl=15m
   ```

3. **The registry marker.** `vault_kv_secrets_list_v2` fails on an empty path rather than returning nothing, which would make removing the last tenant impossible. A leaf key keeps the listing non-empty; the module ignores it:

   ```sh
   vault kv put -mount=secret tenants/_registry purpose=keeps-the-tenant-listing-non-empty
   ```

4. **A published chart.** The module installs `chart_name` at an exact `chart_version` from `chart_repository`, preferably an OCI registry. The FFmpegLab chart lives in `ffmpeglab/server` under `deploy/helm/ffmpeglab` and is **not published yet**; publishing 0.8.0 or later is required before the sync can install anything.

### Running it in the cluster

The CronJob runs in `platform-system` every five minutes, one run at a time. It logs in to Vault with the ServiceAccount token the kubelet projects into the pod, read fresh on every run; no Vault token is stored. State lives in a Secret in the same namespace through the `kubernetes` backend.

```sh
kubectl apply -f deploy/tenant-sync/k8s/rbac.yaml

kubectl create configmap tenant-sync-tf -n platform-system \
  --from-file=deploy/tenant-sync/

kubectl create configmap tenant-sync-vars -n platform-system \
  --from-literal=TF_VAR_vault_address=https://vault.example.com \
  --from-literal=TF_VAR_chart_repository=oci://<registry>/<namespace> \
  --from-literal=TF_VAR_chart_version=<x.y.z>

kubectl apply -f deploy/tenant-sync/k8s/cronjob.yaml
```

`--from-file` on a directory takes its files and skips `k8s/`. Re-create `tenant-sync-tf` after changing the module. The sync can create and delete namespaces and everything the chart puts in them, including Secrets (Helm keeps release history there); keep the ServiceAccount to this one job.

### Variables

| Variable | Default | |
|---|---|---|
| `vault_address` | n/a | required |
| `chart_repository` | n/a | required, e.g. `oci://registry.example.com/charts` |
| `chart_version` | n/a | required, an exact version |
| `chart_name` | `ffmpeglab` | |
| `vault_role` | `tenant-sync` | |
| `vault_auth_mount` | `kubernetes` | |
| `vault_jwt_path` | the projected ServiceAccount token | |
| `kube_config_path` | `null`, in-cluster | set when running outside the cluster |
| `tenant_mount` / `tenant_prefix` | `secret` / `tenants` | |
| `namespace_prefix` | `ffmpeglab-` | |
| `secret_refresh_interval` | `5m` | how often ESO re-reads each record |
| `cluster_secret_store_name` | `vault-backend` | |
| `chart_values` | `{}` | merged over the defaults for every release |
| `image_tag` | `""` | the chart's `appVersion` when empty |

Check the module without touching anything: `terraform fmt -check && terraform init -backend=false && terraform validate` in `deploy/tenant-sync`.

### Reloader annotation

The sync sets `reloader.stakater.com/auto: "true"` through the chart's `deploymentAnnotations`, so it lands on each Deployment's metadata. That is where Reloader looks; an annotation on the pod template does not trigger a rollout.

### Removing a tenant and limits

- Remove a tenant with `vault kv metadata delete -mount=secret tenants/<userId>/<projectId>`. A plain `vault kv delete` only marks the latest version deleted, so the key is still listed and ESO keeps failing to read it.
- The record's on/off flag (`ffmpeglabStatus`) is not honoured: reading it would put the record into state. A tenant runs while its key exists.
- Helm waits for the `ExternalSecret` to be `Ready`. If the record is unreadable the release is not installed and the run fails instead of leaving a crash-looping tenant.

---

## Optional integrations

The hosting core above does not need any of these. They are kept for products that want them.

### Supabase-backed tenants

If the calling user has connected a Supabase project (**Supabase Connect**, OAuth2), `POST /platform/connect/:clusterId/:id` provisions a *Supabase tenant* instead of a plain one: it creates a dedicated Postgres role in the user's project (grants on the `public` schema), optionally runs a `bootstrapSQL` template (`{{role}}`, `{{userId}}`, `{{projectId}}`, `{{database}}` are substituted), and writes the credentials into the tenant record alongside the usual fields (`DB_*`, `SUPABASE_ANON_KEY`, `S3_*`, …). Deployment is identical afterwards.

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

- **Git Webhook as are still WIP** `/git/webhook/github` needs `req.rawBody` for HMAC verification and answers `400 Missing raw body` until the app is created with `rawBody: true` (or an `express.json({ verify })` middleware is mounted before Nest's body parser).
- **`/validator/pipeline/...` is unauthenticated.** Restrict it to internal traffic only.

---

## License

MIT License. See [LICENSE](LICENSE).

## Links

- Website: [opentenant.org](https://opentenant.org)
- GitHub: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Documentation: [platform.opentenant.org/docs](https://platform.opentenant.org/docs)

Open source, self-hostable, and privacy-first.
