# opentenant-platform

**TypeScript client for the [OpenTenant Platform](https://github.com/opentenant/platform) REST API.** Register Kubernetes clusters, create tenants from Helm charts, and run deployments from your own backend or UI, with typed requests and responses generated from the platform's OpenAPI spec.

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
- **Deploys are Terraform runs.** The API edits desired state; a run reconciles the cluster with it.
- **Scoped per user and cluster.** A run only deploys the calling user's tenants on the chosen cluster.

This package is the client for that API. For running and configuring the platform itself, see the [platform README](https://github.com/opentenant/platform#readme). Full method reference: [docs](https://github.com/opentenant/platform/blob/main/sdk/ts/docs/).

## Install

```bash
npm install opentenant-platform
```

> The examples assume the client was generated with OpenAPI Generator's `typescript-axios` template (see [Regenerating](#regenerating-the-sdk)). Class and method names follow the spec's tags and `operationId`s, so check the package's `docs/` folder if a name differs in your build.

## Quick start

Every endpoint except the OAuth/login redirects and webhooks needs a **Supabase Auth JWT** of the calling user. The platform validates it against its Supabase project and uses the user ID inside as the isolation key.

```ts
import { Configuration, K8sApi, TenantApi, TFApi } from 'opentenant-platform';

const config = new Configuration({
  basePath: 'https://platform.example.com',  // the spec declares no server, so this is required
  accessToken: session.access_token,         // Supabase user JWT (string or () => string)
});

const k8s = new K8sApi(config);
const tenants = new TenantApi(config);
const runs = new TFApi(config);
```

With `@supabase/supabase-js`:

```ts
const { data } = await supabase.auth.getSession();
const config = new Configuration({
  basePath: PLATFORM_URL,
  accessToken: () => supabase.auth.getSession().then(r => r.data.session!.access_token),
});
```

## Deploy a tenant

Register a cluster, create a tenant on it, then create and start a run.

```ts
// 1. Register a cluster. The kubeconfig is validated, pinged and stored in Vault. It is never returned.
const { data: cluster } = await k8s.k8sControllerRegisterCluster({
  name: 'prod-eu',
  kubeconfig: kubeconfigYaml,          // certificates embedded, no file paths
});
if (!cluster.valid) throw new Error('cluster unreachable');

// 2. Create a tenant on that cluster. Idempotent per (cluster, tenantId).
await tenants.tenantControllerConnectProject(cluster.id, 'acme-prod', {
  chartSource: 'oci://ghcr.io/example/my-app-chart',   // OCI chart, or ./path for a chart mounted with the platform
  chartVersion: '1.4.0',
  defaultValues: { replicaCount: 2 },
  env: { PLATFORM_HOST: 'https://platform.example.com' }, // every key becomes a key in the tenant's Secret
});

// 3. Create the run, then start it.
const { data: run } = await runs.tfControllerCreateRun({
  clusterId: cluster.id,
  title: 'deploy acme-prod',
  public: false,
  status: 'running',        // required by the current schema, overwritten by the server
  startedAt: Date.now(),    // same
});
await runs.tfControllerStartRun({                         // see "Current limitations"
  data: { id: run.id },
  headers: { 'Content-Type': 'application/json' },
});

// 4. Poll until it finishes.
let status = run.status;
while (!['succeeded', 'failed'].includes(status)) {
  await new Promise(r => setTimeout(r, 3000));
  status = (await runs.tfControllerGetRun(run.id)).data.status;
}
console.log(status);        // 'succeeded' → namespace opentenant-acme-prod now runs your chart
```

Run status moves `created` → `queue` → `running` → `succeeded` | `failed`. A run is killed after 30 minutes.

> **Tenant IDs become Kubernetes names.** The ID is used for the namespace, the Helm release and the Secret. Use lowercase letters, digits and `-`, and keep it short (releases are limited to 53 characters). The API does not validate this yet.

### Tail the logs

```ts
let from = new Date(0).toISOString();
for (;;) {
  const { data } = await runs.tfControllerRenderLogs('ASC', from, run.id);  // (direction, from, id)
  for (const piece of data.logs) {
    process.stdout.write(piece.logs);
    from = new Date(piece.date).toISOString();
  }
  // ...stop when the run is finished
  await new Promise(r => setTimeout(r, 2000));
}
```

### Turn a tenant off or on

```ts
await tenants.tenantControllerToggleTenant(cluster.id, 'off', 'acme-prod');  // (clusterId, status, id)
// then create and start a run: 'off' uninstalls the Helm release, keeps the namespace and credentials
```

> **Argument order follows the spec, not the URL.** For several operations the generated signature lists path parameters in the order the spec declares them: `tenantControllerGetTenant(id, clusterId)`, `tenantControllerToggleTenant(clusterId, status, id)`, `tfControllerRenderLogs(direction, from, id)`. Rely on your editor's types.

## API overview

| Class | Tag | Purpose | Methods |
|---|---|---|---|
| `K8sApi` | K8s | Cluster registry | `k8sControllerRegisterCluster`, `…ListClusters`, `…GetCluster`, `…DeleteCluster` |
| `TenantApi` | Tenant | Tenants and Supabase Connect | `tenantControllerConnectProject`, `…GetTenant`, `…ToggleTenant`, `…Me`, `…Organizations`, `…Projects`, `…ApplyMigration`, `…PlatformLogin` |
| `TFApi` | TF | Terraform runs and logs | `tfControllerCreateRun`, `…StartRun`, `…ListRuns`, `…GetRun`, `…RenderLogs` |
| `PipelineApi` | Pipeline | Git-backed migration pipelines (optional) | `pipelineControllerInitGitLogin`, `…Whoami`, `…ListRepos`, `…Contents`, `…AttachPipeline`, `…CreateRepo`, `…GetPipeline`, `…UpdatePipeline`, `…DetachPipeline`, `…ListPipelines` |
| `LoginApi` | Login | Supabase Connect OAuth2 (browser redirects) | `loginControllerPlatformLogin`, `…PlatformLoginRedirect`, `…PlatformLoginCallback` |
| `GithubLoginApi`, `GitlabLoginApi` | GithubLogin, GitlabLogin | Git provider OAuth (browser redirects) | login, redirect, callback, install, disconnect |
| `WebhookApi` | Webhook | Push events from GitHub/GitLab | Called by the providers, not by your app |
| `ValidatorApi` | Validator | Internal pipeline lookup | Internal, unauthenticated |

Everything you need to host tenants is in `K8sApi`, `TenantApi` and `TFApi`. The rest belongs to optional integrations (Supabase Connect and Git pipelines); the login classes and webhooks are meant for browsers and Git providers, not for server-side SDK calls.

### Models worth knowing

| Model | Used by | Notes |
|---|---|---|
| `RegisterClusterDTO` / `ClusterDTO` | `K8sApi` | `ClusterDTO` has `id`, `valid`, `serverVersion`, timestamps. The kubeconfig is never in a response. |
| `ConnectProjectDTO` | `tenantControllerConnectProject` | `chartSource` and `env` are required. |
| `SupabaseTenantDTO` | `tenantControllerGetTenant` | Includes `clusterId` and `serviceStatus`. |
| `TfRunDTO` / `TF` | `TFApi` | `TF` is the stored run: `status`, `cluster`, `data`, `result`, `date`. |
| `LogsResponse` / `LogPiece` | `tfControllerRenderLogs` | One `LogPiece` per output chunk, with `date` and `logs`. |

The spec also contains the Supabase Management API schemas (`OrganizationResponseV1`, `V1ProjectResponse`, …). They are included because the Supabase Connect endpoints return them, and they appear as extra models in the package.

## Errors

The client throws an `AxiosError` for any non-2xx response.

```ts
import { isAxiosError } from 'axios';

try {
  await tenants.tenantControllerConnectProject(clusterId, 'acme-prod', body);
} catch (err) {
  if (isAxiosError(err)) {
    console.error(err.response?.status, err.response?.data);   // e.g. 401 with an expired JWT
  }
  throw err;
}
```

Common cases: `401` (missing or expired JWT), `400 cluster_invalid` (starting a run on a cluster whose last ping failed), `400 invalid_kubeconfig` and its variants (`kubeconfig_exec_plugins_unsupported`, `kubeconfig_file_paths_unsupported`) when registering a cluster, `404 cluster_not_found`.

## Current limitations

These come from the current OpenAPI spec and are visible in the generated client. Until the spec is tightened, use the workarounds shown above.

- **Starting a run takes no typed body.** The spec declares no request body for `PUT /k8s/terraform/runs`, so `tfControllerStartRun` has no parameter for `{ id }`. Pass it through the request options as shown in [Deploy a tenant](#deploy-a-tenant).
- **Creating a run asks for server-owned fields.** `TfRunDTO` marks `status` and `startedAt` as required even though the server overwrites them.
- **Authorization header.** Operations reference a security scheme named `user`, while the spec defines one named `bearer`. If your generated client does not send `Authorization` from `accessToken`, set it explicitly: `new Configuration({ basePath, baseOptions: { headers: { Authorization: \`Bearer ${jwt}\` } } })`.
- **Untyped path parameters and responses.** Tenant routes declare their path parameters without a type, so they appear as `any`, and `connectProject` and `toggleTenant` have no typed response.
- **`getTenant` response type.** `SupabaseTenantDTO` marks Supabase-only fields (`ref`, `status`, `bootstrapSQL`, …) as required, but Helm tenants do not have them.

## Regenerating the SDK

The spec is served by a running platform at `/api-json` (Swagger UI at `/api`, Scalar at `/docs`).

```bash
npx @openapitools/openapi-generator-cli generate \
  -i http://localhost:7001/api-json \
  -g typescript-axios \
  -o sdk/ts \
  --additional-properties=npmName=opentenant-platform,supportsES6=true
```

Regenerate after any controller or DTO change, then publish the package with a version bump.

## License

MIT. See [LICENSE](https://github.com/opentenant/platform/blob/main/LICENSE).

## Links

- Platform: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Method reference: [sdk/ts/docs](https://github.com/opentenant/platform/blob/main/sdk/ts/docs/)
- Website: [opentenant.org](https://opentenant.org)