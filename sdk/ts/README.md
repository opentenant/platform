# opentenant-platform

**TypeScript client for the [OpenTenant Platform](https://github.com/opentenant/platform) REST API.** Register Kubernetes clusters, create tenants from Helm charts, expose them on a hostname, and run deployments from your own backend or UI, with typed requests and responses generated from the platform's OpenAPI spec.

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

## What the platform does

OpenTenant is an embeddable hosting backend. You give it a Helm chart and a Kubernetes cluster; it gives every customer an isolated, white-label instance.

```
Your product ──(this SDK)──▶ OpenTenant Platform ──writes──▶ Vault
                                    │ terraform apply
                                    ▼
                      Your Kubernetes cluster ◀──reads── External Secrets Operator
                      per tenant: Namespace · ExternalSecret → Secret · Helm release
                                    ▲
                           Reloader rolls pods when the Secret changes
```

- **One release per tenant**, in its own namespace, from any compatible chart.
- **Secrets stay in Vault.** Tenant records are written to Vault, copied into cluster Secrets by External Secrets Operator, and Reloader restarts only that tenant's pods when a value changes.
- **DNS is one PUT.** `PUT /k8s/clusters/:cid/dns/tenants/:tid` gives a tenant a hostname: an Ingress at `boundFQDN` → `serviceName:boundPort`, plus a matching CoreDNS entry.
- **Deploys are Terraform runs.** The API edits desired state; a run reconciles the cluster with it.
- **Scoped per user and cluster.** A run only deploys the calling user's tenants on the chosen cluster.

For running and configuring the platform itself, see the [platform README](https://github.com/opentenant/platform#readme).

## Install

```bash
npm install opentenant-platform
```

## Getting Started

Generated with OpenAPI Generator's `typescript-fetch` template. Class and method names follow the spec's tags and `operationId`s.

Every endpoint except the OAuth/login redirects and webhooks needs a **Supabase Auth JWT** of the calling user. The platform validates it against its Supabase project and uses the user ID inside as the isolation key. `K8sApi`, `DnsApi`, `ConfApi` and `ApiKeyApi` also accept API keys in `Authorization: Bearer <key>`.

```ts
import {
  Configuration,
  K8sApi, DnsApi, TenantApi, TFApi,
  PipelineApi, ConfApi, ApiKeyApi,
} from 'opentenant-platform';

const config = new Configuration({
  basePath: 'https://platform.example.com',  // the spec declares no server, so this is required
  accessToken: session.access_token,         // Supabase user JWT (string or () => string | Promise<string>)
});

const k8s      = new K8sApi(config);
const dns      = new DnsApi(config);
const tenants  = new TenantApi(config);
const runs     = new TFApi(config);
const pipes    = new PipelineApi(config);
const conf     = new ConfApi(config);
const apiKeys  = new ApiKeyApi(config);
```

With `@supabase/supabase-js`:

```ts
const config = new Configuration({
  basePath: PLATFORM_URL,
  accessToken: () =>
    supabase.auth.getSession().then((r) => r.data.session!.access_token),
});
```

---

## Documentation for API Endpoints

All URIs are relative to `basePath`.

Class | Method | HTTP request | Path
----- | ------ | ------------ | ----
**K8sApi** | `k8sControllerRegisterCluster` | **POST** | `/k8s/clusters`
**K8sApi** | `k8sControllerListClusters` | **GET** | `/k8s/clusters`
**K8sApi** | `k8sControllerListSharedClusters` | **GET** | `/k8s/shared/clusters`
**K8sApi** | `k8sControllerGetSharedCluster` | **GET** | `/k8s/shared/clusters/{clusterId}`
**K8sApi** | `k8sControllerGetCluster` | **GET** | `/k8s/clusters/{clusterId}`
**K8sApi** | `k8sControllerDeleteCluster` | **DELETE** | `/k8s/clusters/{clusterId}`
**K8sApi** | `k8sControllerGetEsoStatus` | **GET** | `/k8s/clusters/{clusterId}/eso/status`
**K8sApi** | `k8sControllerInstallEso` | **POST** | `/k8s/clusters/{clusterId}/eso/install`
**DnsApi** | `dnsControllerGetDnsStatus` | **GET** | `/k8s/clusters/{clusterId}/dns/status`
**DnsApi** | `dnsControllerInstallCoreDns` | **POST** | `/k8s/clusters/{clusterId}/dns/install`
**DnsApi** | `dnsControllerGetIngressStatus` | **GET** | `/k8s/clusters/{clusterId}/ingress/status`
**DnsApi** | `dnsControllerInstallIngress` | **POST** | `/k8s/clusters/{clusterId}/ingress/install`
**DnsApi** | `dnsControllerListBindings` | **GET** | `/k8s/clusters/{clusterId}/dns/tenants`
**DnsApi** | `dnsControllerGetBinding` | **GET** | `/k8s/clusters/{clusterId}/dns/tenants/{projectId}`
**DnsApi** | `dnsControllerSetBinding` | **PUT** | `/k8s/clusters/{clusterId}/dns/tenants/{projectId}`
**DnsApi** | `dnsControllerDeleteBinding` | **DELETE** | `/k8s/clusters/{clusterId}/dns/tenants/{projectId}`
**TenantApi** | `tenantControllerConnectProject` | **POST** | `/platform/connect/{clusterId}/{projectId}`
**TenantApi** | `tenantControllerPlatformLogin` | **GET** | `/platform/connect`
**TenantApi** | `tenantControllerGetTenant` | **GET** | `/platform/tenant/{clusterId}/{id}`
**TenantApi** | `tenantControllerToggleTenant` | **PUT** | `/platform/tenant/{clusterId}/{id}/{status}`
**TenantApi** | `tenantControllerApplyMigration` | **POST** | `/platform/migration`
**TenantApi** | `tenantControllerMe` | **GET** | `/platform/me`
**TenantApi** | `tenantControllerOrganizations` | **GET** | `/platform/organizations`
**TenantApi** | `tenantControllerProjects` | **GET** | `/platform/projects/{orgId}`
**TFApi** | `tfControllerCreateRun` | **POST** | `/k8s/terraform/runs`
**TFApi** | `tfControllerStartRun` | **PUT** | `/k8s/terraform/runs`
**TFApi** | `tfControllerListRuns` | **GET** | `/k8s/terraform/runs`
**TFApi** | `tfControllerGetRun` | **GET** | `/k8s/terraform/runs/{runId}`
**TFApi** | `tfControllerRenderLogs` | **GET** | `/k8s/terraform/logs/{id}`
**PipelineApi** | `pipelineControllerInitGitLogin` | **GET** | `/git/login/{provider}/init`
**PipelineApi** | `pipelineControllerWhoami` | **GET** | `/git/whoami`
**PipelineApi** | `pipelineControllerListRepos` | **GET** | `/git/{platform}/repos`
**PipelineApi** | `pipelineControllerContents` | **GET** | `/git/{platform}/repos/{repo}/contents/{path}`
**PipelineApi** | `pipelineControllerAttachPipeline` | **POST** | `/git/pipeline`
**PipelineApi** | `pipelineControllerCreateRepo` | **POST** | `/git/repo`
**PipelineApi** | `pipelineControllerGetPipeline` | **GET** | `/git/pipeline/{projectId}`
**PipelineApi** | `pipelineControllerUpdatePipeline` | **PUT** | `/git/pipeline/{projectId}`
**PipelineApi** | `pipelineControllerDetachPipeline` | **DELETE** | `/git/pipeline/{projectId}`
**PipelineApi** | `pipelineControllerListPipelines` | **GET** | `/git/pipelines`
**LoginApi** | `loginControllerPlatformLogin` | **GET** | `/platform/login`
**LoginApi** | `loginControllerPlatformLoginRedirect` | **GET** | `/platform/login/redirect`
**LoginApi** | `loginControllerPlatformLoginCallback` | **GET** | `/platform/oauth2/callback`
**GithubLoginApi** | `githubLoginControllerGitHubLogin` | **GET** | `/git/login/github`
**GithubLoginApi** | `githubLoginControllerGitHubLoginRedirect` | **GET** | `/git/login/github/redirect`
**GithubLoginApi** | `githubLoginControllerInstallApp` | **GET** | `/git/login/github/install`
**GithubLoginApi** | `githubLoginControllerGithubCallback` | **GET** | `/git/login/callback`
**GithubLoginApi** | `githubLoginControllerInstallationCallback` | **GET** | `/git/login/installation/callback`
**GitlabLoginApi** | `gitlabLoginControllerGitlabLogin` | **GET** | `/git/login/gitlab`
**GitlabLoginApi** | `gitlabLoginControllerGitlabLoginRedirect` | **GET** | `/git/login/gitlab/redirect`
**GitlabLoginApi** | `gitlabLoginControllerGitlabCallback` | **GET** | `/git/login/gitlab/callback`
**GitlabLoginApi** | `gitlabLoginControllerDisconnect` | **GET** | `/git/login/gitlab/disconnect`
**WebhookApi** | `webhookControllerGithubWebhook` | **POST** | `/git/webhook/github`
**WebhookApi** | `webhookControllerGitlabWebhook` | **POST** | `/git/webhook/gitlab`
**ValidatorApi** | `validatorControllerGetPipeline` | **GET** | `/validator/pipeline/{projectId}/{userId}`
**ConfApi** | `confControllerGetCharts` | **GET** | `/conf/charts`
**ConfApi** | `confControllerWriteCharts` | **POST** | `/conf/charts`
**ConfApi** | `confControllerGetSettings` | **GET** | `/conf/settings`
**ConfApi** | `confControllerWriteSettings` | **POST** | `/conf/settings`
**ConfApi** | `confControllerGetHosts` | **GET** | `/conf/hosts`
**ConfApi** | `confControllerWriteHosts` | **POST** | `/conf/hosts`
**ApiKeyApi** | `apiKeyControllerFindAll` | **GET** | `/apikey`
**ApiKeyApi** | `apiKeyControllerCreate` | **POST** | `/apikey`
**ApiKeyApi** | `apiKeyControllerDeleteOne` | **DELETE** | `/apikey/{id}`

> **Argument order follows the spec, not the URL.** Several operations list path parameters in the order the spec declares them: `tenantControllerGetTenant(id, clusterId)`, `tenantControllerToggleTenant(clusterId, status, id)`, `tfControllerRenderLogs(direction, from, id)`. Rely on your editor's types, not the URL string.

---

## End-to-end example: deploy a tenant and give it a hostname

Register a cluster, install ingress-nginx once, create a tenant, run it, and bind a hostname.

```ts
import { Configuration, K8sApi, DnsApi, TenantApi, TFApi } from 'opentenant-platform';
import { readFileSync } from 'node:fs';

const config = new Configuration({ basePath: PLATFORM_URL, accessToken: jwt });
const k8s = new K8sApi(config);
const dns = new DnsApi(config);
const tenants = new TenantApi(config);
const runs = new TFApi(config);

// 1. Register the cluster. Kubeconfig is validated, pinged and stored in Vault; never returned.
const { data: cluster } = await k8s.k8sControllerRegisterCluster({
  name: 'prod-eu',
  kubeconfig: readFileSync('~/.kube/config', 'utf8'),
});
if (!cluster.valid) throw new Error('cluster unreachable');

// 2. One-time per cluster: install ingress-nginx (skip on managed clusters that already have it).
await dns.dnsControllerInstallIngress(cluster.id, { serviceType: 'LoadBalancer' });

// 3. Create the tenant (idempotent per cluster+tenantId). Leave boundFQDN/boundPort unset for now.
await tenants.tenantControllerConnectProject(cluster.id, 'acme-prod', {
  chartSource: 'oci://registry-1.docker.io/bitnamicharts/nginx',
  chartVersion: '18.1.4',
  defaultValues: { service: { type: 'ClusterIP', ports: { http: 8080 } } },
  env: { PLATFORM_HOST: 'https://platform.example.com' },  // every key lands in the tenant Secret
});

// 4. Create and start the run.
const { data: run } = await runs.tfControllerCreateRun({
  clusterId: cluster.id,
  title: 'deploy acme-prod',
  public: false,
  status: 'running',       // required by the current schema; the server overwrites it
  startedAt: Date.now(),   // same
});
await runs.tfControllerStartRun({
  data: { id: run.id },
  headers: { 'Content-Type': 'application/json' },
});

// 5. Poll until it finishes.
let status = run.status;
while (!['succeeded', 'failed'].includes(status)) {
  await new Promise((r) => setTimeout(r, 3000));
  status = (await runs.tfControllerGetRun(run.id)).data.status;
}
if (status !== 'succeeded') throw new Error(`run ${run.id} ${status}`);

// 6. Bind a hostname. Persists the record first, then upserts the Ingress and CoreDNS entry.
const { data: bind } = await dns.dnsControllerSetBinding(cluster.id, 'acme-prod', {
  boundFQDN: 'acme.example.com',
  boundPort: 8080,
});
console.log(bind); // { dns: true, ingress: true, boundFQDN: 'acme.example.com', boundPort: 8080 }
```

Run status moves `created` → `queue` → `running` → `succeeded` | `failed`. A run is killed after 30 minutes.

> **Tenant IDs become Kubernetes names.** The ID is used for the namespace, the Helm release and the Secret. Lowercase letters, digits and `-`; keep it short (releases are limited to 53 characters). The API does not validate this yet.

---

## API examples

### `K8sApi` — cluster registry and ESO

```ts
import { K8sApi } from 'opentenant-platform';
const k8s = new K8sApi(config);

// Register. Body: RegisterClusterDTO. Kubeconfig is validated + pinged; result is `valid`.
const { data: cluster } = await k8s.k8sControllerRegisterCluster({
  name: 'prod-eu',
  kubeconfig: kubeconfigYaml,       // embedded certs/keys, no file paths
  endpoint: 'https://10.0.0.1:6443', // optional; derived from current-context otherwise
});

// List (own clusters). Kubeconfig omitted from every response.
const { data: clusters } = await k8s.k8sControllerListClusters();

// List / get clusters shared with everyone (`shared: true` at registration).
const { data: shared } = await k8s.k8sControllerListSharedClusters();
const { data: one }    = await k8s.k8sControllerGetSharedCluster('cluster-id');

// Get one, delete one.
const { data: mine } = await k8s.k8sControllerGetCluster('cluster-id');
await k8s.k8sControllerDeleteCluster('cluster-id');

// External Secrets Operator status / install (one-time per cluster).
const { data: esoStatus } = await k8s.k8sControllerGetEsoStatus(
  'cluster-id',
  'external-secrets',   // optional namespace, default 'external-secrets'
  'vault-backend',      // optional storeName, default 'vault-backend'
);
await k8s.k8sControllerInstallEso('cluster-id', {
  namespace: 'external-secrets',
  version: '0.18.2',
  vaultRole: 'external-secrets',
  useJwtAuth: true,
  vaultKvMount: 'secret',
});
```

### `DnsApi` — CoreDNS, ingress-nginx, per-tenant bindings

New in this release. Read endpoints require `k8s:r` or `dns:r` or `dns:*` or `admin`; writes require `k8s:w` or `dns:w` or `dns:*` or `admin`.

```ts
import { DnsApi } from 'opentenant-platform';
const dns = new DnsApi(config);

// ── CoreDNS ────────────────────────────────────────────────────────────
const { data: dnsStatus } = await dns.dnsControllerGetDnsStatus('cluster-id');
//   { installed, ready, version?, namespace, serviceClusterIP?, pods?, message? }

await dns.dnsControllerInstallCoreDns('cluster-id', {
  namespace: 'kube-system',
  version: '1.36.1',
  clusterIP: '10.96.0.10',   // keep the kubelet's --cluster-dns on managed clusters
  serviceName: 'kube-dns',
});

// ── ingress-nginx ──────────────────────────────────────────────────────
const { data: ingStatus } = await dns.dnsControllerGetIngressStatus('cluster-id');
//   { installed, ready, version?, namespace, ingressClass?, loadBalancerHost?, loadBalancerIP?, pods?, message? }

await dns.dnsControllerInstallIngress('cluster-id', {
  namespace: 'ingress-nginx',
  version: '4.11.3',
  ingressClass: 'nginx',
  serviceType: 'LoadBalancer',   // 'LoadBalancer' | 'NodePort' | 'ClusterIP'
});

// ── Per-tenant bindings ───────────────────────────────────────────────
const { data: bindings } = await dns.dnsControllerListBindings('cluster-id');
//   TenantBindingDTO[]: { projectId, userId, clusterId, boundFQDN?, boundPort?, namespace?, serviceName? }

const { data: one } = await dns.dnsControllerGetBinding('cluster-id', 'acme-prod');

// Persist the binding first, then upsert the Ingress + patch CoreDNS. Idempotent.
const { data: result } = await dns.dnsControllerSetBinding('cluster-id', 'acme-prod', {
  boundFQDN: 'acme.example.com',
  boundPort: 8080,
  // optional overrides:
  // namespace:   'opentenant-acme-prod',
  // serviceName: 'acme-prod',
});
//   BindTenantResultDTO: { dns, ingress, boundFQDN, boundPort, message? }

// Reverse all four steps: delete Ingress, remove CoreDNS entry, clear binding on tenant record.
await dns.dnsControllerDeleteBinding('cluster-id', 'acme-prod');
```

### `TenantApi` — tenants and Supabase Connect

```ts
import { TenantApi } from 'opentenant-platform';
const tenants = new TenantApi(config);

// Create (idempotent). ConnectProjectDTO requires `chartSource` and `env`;
// boundFQDN/boundPort are accepted here too, but only persisted — they do NOT
// reconcile the Ingress/CoreDNS. Use dnsControllerSetBinding for that.
const { data: created } = await tenants.tenantControllerConnectProject(
  'cluster-id',
  'acme-prod',
  {
    chartSource: 'oci://ghcr.io/example/my-app-chart',
    chartVersion: '1.4.0',
    defaultValues: { replicaCount: 2 },
    env: { PLATFORM_HOST: 'https://platform.example.com' },
    boundFQDN: 'acme.example.com',   // optional
    boundPort: 8080,                 // optional
  },
);

// Read.
const { data: tenant } = await tenants.tenantControllerGetTenant('acme-prod', 'cluster-id');
// NOTE: (id, clusterId) order — spec order, not URL order.

// Toggle serviceStatus. 'off' uninstalls the release on the next run; namespace + credentials stay.
await tenants.tenantControllerToggleTenant('cluster-id', 'off', 'acme-prod');
// NOTE: (clusterId, status, id).

// Supabase Connect (optional, only if the user has linked a Supabase project).
const { data: me } = await tenants.tenantControllerMe();
const { data: orgs } = await tenants.tenantControllerOrganizations();
const { data: projects } = await tenants.tenantControllerProjects('org-id');
const { data: login } = await tenants.tenantControllerPlatformLogin();
//   { redirectUri }: send the user's browser to it
await tenants.tenantControllerApplyMigration({ projectId, sql, name });

// Ad-hoc SQL against the tenant's Supabase project.
await tenants.tenantControllerApplyMigration({
  projectId: 'supabase-project-id',
  sql: 'create table if not exists hello (id int);',
  name: 'init-hello',
});
```

### `TFApi` — Terraform runs and logs

```ts
import { TFApi } from 'opentenant-platform';
const runs = new TFApi(config);

// Create. Body shape is TfRunDTO — the server overwrites `status` and `startedAt`.
const { data: run } = await runs.tfControllerCreateRun({
  clusterId: 'cluster-id',
  title: 'deploy acme-prod',
  public: false,
  status: 'running',
  startedAt: Date.now(),
});

// Start. ⚠️ No typed body — the spec omits it; pass the id through init overrides.
await runs.tfControllerStartRun({
  data: { id: run.id },
  headers: { 'Content-Type': 'application/json' },
});

// List / get.
const { data: all } = await runs.tfControllerListRuns();
const { data: one } = await runs.tfControllerGetRun(run.id);
//   one.status: 'created' | 'queue' | 'running' | 'succeeded' | 'failed'
//   one.result: { exitCode, output }

// Tail logs. Signature is (direction, from, id) — spec order, not URL order.
let from = new Date(0).toISOString();
for (;;) {
  const { data } = await runs.tfControllerRenderLogs('ASC', from, run.id);
  for (const piece of data.logs) {
    process.stdout.write(piece.logs);
    from = new Date(piece.date).toISOString();
  }
  await new Promise((r) => setTimeout(r, 2000));
}
```

### `PipelineApi` — git-backed migration pipelines (optional)

```ts
import { PipelineApi } from 'opentenant-platform';
const pipes = new PipelineApi(config);

// Connect a provider.
const { data: gh } = await pipes.pipelineControllerInitGitLogin('github', 'project-id');
window.location.href = gh.redirectUri;
const { data: profile } = await pipes.pipelineControllerWhoami('github');

// Browse.
const { data: repos } = await pipes.pipelineControllerListRepos('github');
const { data: files } = await pipes.pipelineControllerContents(
  'github', 'owner/repo', 'migrations/', 'main',
);

// Attach a pipeline (verifies the path exists at ref, invites the agent user).
await pipes.pipelineControllerAttachPipeline({
  platform: 'github',
  repoFullName: 'owner/repo',
  path: 'migrations/',
  ref: 'main',
  projectId: 'supabase-project-id',
});

// Create a repo and attach in one call.
await pipes.pipelineControllerCreateRepo({
  platform: 'github',
  repoFullName: 'owner/new-repo',
  path: 'migrations/',
  ref: 'main',
  projectId: 'supabase-project-id',
});

// Manage.
const { data: pipe } = await pipes.pipelineControllerGetPipeline('project-id');
await pipes.pipelineControllerUpdatePipeline('project-id', {
  path: 'migrations/',
  ref: 'main',
  status: 'on',
});
await pipes.pipelineControllerDetachPipeline('project-id');
const { data: list } = await pipes.pipelineControllerListPipelines();
```

### `LoginApi`, `GithubLoginApi`, `GitlabLoginApi` — OAuth browser redirects

Called from the browser, not server-side. Each `…Login` / `…Redirect` returns a `redirectUri` the frontend assigns to `window.location.href`.

```ts
import { LoginApi, GithubLoginApi, GitlabLoginApi } from 'opentenant-platform';

const login = new LoginApi(config);
// GET /platform/login       → { redirectUri }
// GET /platform/login/redirect → 302 to Supabase Connect
// GET /platform/oauth2/callback → handled by the platform, redirects via magic link

const gh = new GithubLoginApi(config);
// GET /git/login/github            → { redirectUri }
// GET /git/login/github/redirect   → 302
// GET /git/login/github/install    → 302 to App install
// GET /git/login/callback          → platform
// GET /git/login/installation/callback → platform

const gl = new GitlabLoginApi(config);
// GET /git/login/gitlab            → { redirectUri }
// GET /git/login/gitlab/redirect   → 302
// GET /git/login/gitlab/callback   → platform
// GET /git/login/gitlab/disconnect → { status }
```

### `WebhookApi`, `ValidatorApi` — provider-facing

Not called by your app. `WebhookApi` is invoked by GitHub/GitLab push events; `ValidatorApi` is an internal pipeline lookup that is currently unauthenticated and should be restricted to internal traffic.

### `ConfApi` — global settings, chart allow-list, host emails

`AuthGuard` only: uses API keys, not JWTs. Roles are checked per route (`conf:*`, `conf:r`, `conf:w`).

```ts
import { ConfApi } from 'opentenant-platform';
const conf = new ConfApi(config);

// Chart allow-list (what `chartSource` values tenant creation accepts).
const { data: charts } = await conf.confControllerGetCharts();
await conf.confControllerWriteCharts({ whitelist: ['oci://ghcr.io/example/*'] });

// Global settings.
const { data: settings } = await conf.confControllerGetSettings();
//   Settings = { tenantPermissions: string[] }
await conf.confControllerWriteSettings({ tenantPermissions: ['k8s:r', 'tf:w'] });

// Host emails.
const { data: hosts } = await conf.confControllerGetHosts();
await conf.confControllerWriteHosts({ hostEmails: ['admin@example.com'] });
```

### `ApiKeyApi` — issue and revoke API keys

`withSupabase` guard, so JWT only. Every returned key is prefixed with a hash; the raw key is only shown once, on creation.

```ts
import { ApiKeyApi } from 'opentenant-platform';
const apiKeys = new ApiKeyApi(config);

// List keys (apikey value omitted from the response).
const { data: keys } = await apiKeyControllerFindAll();

// Create. Body: { expiration (epoch ms), roles (string[]) }.
const { data: created } = await apiKeyControllerCreate({
  expiration: Date.now() + 90 * 24 * 3600 * 1000,
  roles: ['k8s:r', 'tf:w', 'dns:w'],
});
console.log(created.apikey);   // shown once — store it securely

// Revoke.
await apiKeyControllerDeleteOne(created.id);
```

---

## Documentation for Models

The `typescript-fetch` template generates one class per schema. Every property is `readonly` on the generated class and available as a plain shape in the corresponding `…Request` type.

Model | Used by | Notes
----- | ------- | -----
`RegisterClusterDTO` / `ClusterDTO` | `K8sApi` | `ClusterDTO` has `id`, `valid`, `serverVersion`, `shared`, timestamps. The kubeconfig is never in a response.
`InstallEsoDTO` / `EsoStatusDTO` | `K8sApi` | `EsoStatusDTO`: `installed`, `ready`, `storeReady`, `pods`, `version`.
`InstallCoreDnsDTO` / `DnsStatusDTO` | `DnsApi` | `DnsStatusDTO`: `installed`, `ready`, `serviceClusterIP`, `pods`, `version`.
`InstallIngressDTO` / `IngressStatusDTO` | `DnsApi` | `IngressStatusDTO`: `installed`, `ready`, `loadBalancerIP`, `loadBalancerHost`, `ingressClass`, `pods`, `version`.
`SetTenantBindingDTO` / `TenantBindingDTO` | `DnsApi` | `TenantBindingDTO` adds `userId`, `clusterId`, `namespace`, `serviceName` around the binding.
`BindTenantResultDTO` | `DnsApi` | `{ dns: boolean, ingress: boolean, boundFQDN: string, boundPort: number, message?: string }`.
`DeleteBindingResultDTO` | `DnsApi` | `{ deleted: boolean }`.
`ConnectProjectDTO` | `tenantControllerConnectProject` | `chartSource` + `env` are required; `boundFQDN`/`boundPort` are optional and only persisted.
`SupabaseTenantDTO` | `tenantControllerGetTenant` | `HelmTenant`-shaped fields are marked required in the spec; Helm tenants do not have them (see Limitations).
`applyMigrationDTO` | `tenantControllerApplyMigration` | `{ projectId, sql, name }`.
`TfRunDTO` / `TF` | `TFApi` | `TF` is the stored run: `id`, `status`, `cluster`, `data`, `result`, `date`.
`LogsResponse` / `LogPiece` | `tfControllerRenderLogs` | One `LogPiece` per chunk, with `date` and `logs`.
`CreatePipelineDTO` / `PipelineConfig` | `PipelineApi` | `platform` (`'github' \| 'gitlab'`), `repoFullName`, `path`, `ref`, `projectId`, `status`.
`UpdatePipelineDTO` | `pipelineControllerUpdatePipeline` | `{ path?, ref?, status? }`.
`Charts` / `Settings` / `Hosts` | `ConfApi` | `{ whitelist }` / `{ tenantPermissions }` / `{ hostEmails }`.
`Apikey` | `ApiKeyApi` | `id`, `title`, `apikey?` (only on creation), `user_id`, `data: { expiration, roles }`, `date`.
`SupabaseSession`, `SupabaseTenant`, `HelmTenant`, `PipelineConfig` | various | Present in the package; only used by the classes that take them.
Supabase Management API schemas | `TenantApi` | `OrganizationResponseV1`, `V1ProjectResponse`, `OrganizationProjectsResponse`, `V1ProjectWithDatabaseResponseStatus`. Included because Supabase Connect returns them.

---

## Errors

`ResponseError` is thrown for non-2xx. The body is the JSON error payload, if any.

```ts
import { ResponseError } from 'opentenant-platform';

try {
  await k8s.k8sControllerRegisterCluster({ name: 'x', kubeconfig: yaml });
} catch (err) {
  if (err instanceof ResponseError) {
    console.error(err.response.status, await err.response.json());
  }
}
```

Common cases:

- **401** — missing or expired JWT / API key.
- **400 `cluster_invalid`** — starting a run on a cluster whose last ping failed.
- **400 `invalid_kubeconfig`** and variants (`kubeconfig_exec_plugins_unsupported`, `kubeconfig_file_paths_unsupported`) — registration.
- **404 `cluster_not_found`** — DNS/ingress endpoints on a cluster you don't own.
- **404 `tenant_not_found`** — `dnsControllerSetBinding` / `dnsControllerDeleteBinding` on an unregistered tenant.
- **405 `MethodNotAllowedException`** — missing role on `conf:*` / `k8s:w` / `dns:w`.

---

## Current limitations

These come from the current OpenAPI spec and are visible in the generated client.

- **Starting a run takes no typed body.** The spec declares no request body for `PUT /k8s/terraform/runs`, so `tfControllerStartRun` has no parameter for `{ id }`. Pass it through the request options as shown in [End-to-end example](#end-to-end-example-deploy-a-tenant-and-give-it-a-hostname).
- **Creating a run asks for server-owned fields.** `TfRunDTO` marks `status` and `startedAt` as required even though the server overwrites them.
- **Authorization header.** Operations reference a security scheme named `user` while the spec defines one named `bearer`. If your generated client does not send `Authorization` from `accessToken`, set it explicitly: `new Configuration({ basePath, baseOptions: { headers: { Authorization: \`Bearer ${jwt}\` } } })`.
- **Untyped path parameters and responses.** Tenant routes declare their path parameters without a type, so they appear as `any`, and `connectProject` and `toggleTenant` have no typed response.
- **`getTenant` response type.** `SupabaseTenantDTO` marks Supabase-only fields (`ref`, `status`, `bootstrapSQL`, …) as required, but Helm tenants do not have them.
- **DNS routes are grouped under `DnsApi`, not `K8sApi`.** `DnsController` and `K8sController` both live under `/k8s` but generate separate API classes. Import both.

## Regenerating the SDK

The spec is served by a running platform at `/api-json` (Swagger UI at `/api`, Scalar at `/docs`).

```bash
npx @openapitools/openapi-generator-cli generate \
  -i http://localhost:7001/api-json \
  -g typescript-fetch \
  -o sdk/ts \
  --additional-properties=npmName=opentenant-platform,supportsES6=true
```

Regenerate after any controller or DTO change, then publish the package with a version bump. The endpoint table above is the source of truth for `docs/` — if a new controller lands, add a row and regenerate.

## License

MIT. See [LICENSE](https://github.com/opentenant/platform/blob/main/LICENSE).

## Links

- Platform: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Method reference: [sdk/ts/docs](https://github.com/opentenant/platform/blob/main/sdk/ts/docs/)
- Website: [opentenant.org](https://opentenant.org)