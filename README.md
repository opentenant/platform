Here's the updated README with Git integration, pipelines, webhooks, and the new env vars documented — plus a short "known gaps" section for the inconsistencies I spotted in the code.

---

# OpenTenant Platform

[![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com)
[![Vault](https://img.shields.io/badge/Vault-FFD700?style=for-the-badge&logo=vault&logoColor=black)](https://www.vaultproject.io/)
[![NestJS](https://img.shields.io/badge/NestJS-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](https://choosealicense.com/licenses/mit/)

Supabase Extension Template · Git Integrations · Vault · NestJS · TypeScript · MIT License

A secure, idempotent foundation for building Supabase extensions that require Vault‑managed secrets, fine‑grained database permissions, and full organization/project management — plus first‑class **Git provider integration** (GitHub App + OAuth, GitLab OAuth) and a **GitOps pipeline** that applies SQL migrations from a repository to a tenant's Supabase project on push.

The platform handles:

- **Platform user authentication** via Supabase Auth
- **Supabase Connect (OAuth2)** so users can bring their own Supabase projects
- **Tenant provisioning** — a dedicated Postgres role per `(user, project)` pair, idempotent
- **Git connections** — GitHub (OAuth + App installation tokens) and GitLab (SaaS or self‑hosted)
- **Pipelines** — attach a repo/branch/path to a Supabase project; every push to that branch applies the file as a migration
- **All secrets in HashiCorp Vault** — the API itself is stateless

The platform is also the **tenant provisioning authority** for FFmpegLab's Kubernetes deployment: it writes tenant records into Vault, which the [Vault Secrets Operator](#kubernetes-deployment--vso--reloader) turns into cluster Secrets consumed by one Helm release per tenant — with [Reloader](https://github.com/stakater/Reloader) ensuring pods roll automatically whenever a tenant's credentials rotate.

Originally this template was built for ffmpeglab, so ffmpeglab appears here and there as an example tenant.

---

## Why This Template?

When building a Supabase extension (e.g., a file processing service, a data sync tool, or an analytics add‑on), you need to solve multiple challenges:

- **Who is using your platform?** – Users sign up/log in via Supabase Auth. The `userId` from the JWT scopes all operations.
- **Which organizations and projects do they have?** – The template integrates with Supabase's Management API to list organizations and their projects.
- **Which Supabase project do they want to connect?** – Users authorise your extension to access their own Supabase project via Supabase Connect (OAuth2).
- **How to provision secure, isolated tenants?** – Creates dedicated database users per `(user, project)` pair, idempotently.
- **How do schema changes reach the tenant?** – Connect a Git repo/branch, and every push applies the configured SQL file as a migration through the Supabase Management API.
- **How to manage tenant lifecycle?** – Exposes endpoints to enable/disable tenants.

What it gives you:

- Full REST API for organizations, projects, tenants, the OAuth2 flow, Git providers, and pipelines.
- Automatic OAuth2 token refresh (Supabase Connect and GitLab).
- GitHub App installation tokens, minted and cached server‑side from the App's private key.
- Secure credential storage in Vault — no secrets in application state.
- Idempotent provisioning and idempotent pipeline attachment.
- Webhook endpoints for GitHub and GitLab push events.
- A clear hand‑off point to Kubernetes: every tenant record written here becomes deployable infrastructure, with automatic reload on credential rotation.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Your Extension (NestJS)                              │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  @UseGuards(withSupabase) – validates JWT, injects userClaims     │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  SupabaseController / LoginController                             │  │
│  │  - GET  /platform/me                                              │  │
│  │  - GET  /platform/organizations                                   │  │
│  │  - GET  /platform/projects/:orgId                                 │  │
│  │  - GET  /platform/tenant/:id                                      │  │
│  │  - PUT  /platform/tenant/:id/:status                              │  │
│  │  - POST /platform/migration                                       │  │
│  │  - GET  /platform/connect                                         │  │
│  │  - GET  /platform/connect/project/:projectId/:chart               │  │
│  │  - GET  /platform/oauth2/callback                                 │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  PipelineController / GithubLoginController / GitlabLoginController│ │
│  │  - GET    /git/:platform/repos                                    │  │
│  │  - GET    /git/:platform/repos/:repo/contents/*                   │  │
│  │  - POST   /git/pipeline        (attach)                           │  │
│  │  - POST   /git/repo            (create + attach)                  │  │
│  │  - GET    /git/pipelines                                          │  │
│  │  - PUT    /git/pipeline/:projectId                                │  │
│  │  - DELETE /git/pipeline/:projectId                                │  │
│  │  - GET    /git/login/{github,gitlab}[/redirect|/callback]         │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  WebhookController  – POST /git/webhook/{github,gitlab}           │  │
│  │  ValidatorController – GET /validator/pipeline/:projectId/:userId │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  Services: SupabaseService · PipelineService · GithubService      │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────┬──────────────────────────────────────────┘
                               ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                   HashiCorp Vault                                       │
│  secret/users/{userId}/session             → Supabase Connect tokens    │
│  secret/users/{userId}/key                 → tenant service key         │
│  secret/users/{userId}/github-session      → GitHub OAuth session       │
│  secret/users/{userId}/github-installation → GitHub App installation    │
│  secret/users/{userId}/gitlab-session      → GitLab OAuth session       │
│  secret/tenants/{userId}/{projectId}       → Tenant records & DB creds  │
│  secret/pipelines/{userId}/{key}           → Pipeline configs           │
│  secret/pipelines/repoIndex/{key}          → repo → userId index        │
└──────────────────────────────┬──────────────────────────────────────────┘
                               │ read-only (VSO policy)
                               ▼
┌─────────────────────────────────────────────────────────────────────────┐
│              Kubernetes — one Helm release per tenant                   │
│                                                                         │
│   VSO ──writes──▶ K8s Secret ──watched by──▶ Reloader                   │
│                                                 │ secret changed        │
│                                                 ▼                       │
│                              ffmpeglab/server pods                      │
│                     (api / render / file / logs) rolled automatically   │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│                          Supabase (x2)                                  │
│  ┌─────────────────────────────┐  ┌──────────────────────────────────┐  │
│  │  Your Platform's Supabase   │  │  User's External Supabase        │  │
│  │  - Auth (auth.users)        │  │  - PostgreSQL (per-tenant user)  │  │
│  │  - Management API           │  │  - Storage                       │  │
│  └─────────────────────────────┘  └──────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│                     Git providers (via `git-adapter`)                   │
│   github · gitlab.com · gitlab.custom (self-hosted)                     │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## End-to-End Flows

### Flow 1 – Authentication & Discovery

```
Frontend                     NestJS API                  Supabase
   │                             │                           │
   │ GET /platform/me            │                           │
   │  Authorization: Bearer JWT  │                           │
   │────────────────────────────▶│ withSupabase guard        │
   │◀── user info + hasOAuth? ───│ validates JWT             │
   │                             │                           │
   │ GET /platform/organizations │                           │
   │────────────────────────────▶│ Management API call       │
   │◀── orgs list ───────────────│──────────────────────────▶│
   │                             │                           │
   │ GET /platform/projects/:orgId                           │
   │────────────────────────────▶│ Management API call       │
   │◀── projects list ───────────│──────────────────────────▶│
```

### Flow 2 – OAuth2 Connect (Bring Your Own Supabase)

```
Frontend         NestJS API          Supabase Connect          Vault
   │                 │                       │                   │
   │ GET /platform/connect                   │                   │
   │────────────────▶│ store session.user    │                   │
   │◀─ redirectURI ──│ build OAuth2 URL      │                   │
   │                 │                       │                   │
   │ user authorises in browser ────────────▶│                   │
   │                 │                       │                   │
   │ redirect w/ code: GET /platform/oauth2/callback             │
   │────────────────────────────────────────▶│ exchange code     │
   │                 │◀── access+refresh ────│                   │
   │                 │ save session ────────────────────────────▶│ secret/users/{userId}/session
   │                 │ generate magiclink ──▶│                   │
   │◀─ redirect to magiclink / WEBAPP_HOST ──│                   │
```

Expired access tokens are refreshed transparently on every authenticated call:

```ts
getSessionForUser(userId)
  ├─ read secret/users/{userId}/session from Vault
  ├─ if now < created + expires → return session ✅
  └─ else → refresh() via client-oauth2
              ├─ success → saveOauthSession() → overwrite in Vault
              └─ failure → throw 'unable_to_refresh_session'
```

### Flow 3 – Tenant Provisioning (`GET /platform/connect/project/:projectId/:chart`)

```
NestJS API                        Vault              User's Supabase Project
    │                               │                          │
    │ getTenant(userId, projectId)  │                          │
    │──────────────────────────────▶│ tenants/{userId}/{proj}  │
    │◀── exists & enabled? ─────────│                          │
    │     YES → return {status:'on'} (idempotent short-circuit)│
    │                                                          │
    │ createSupaClient(userId) ← session token from Vault      │
    │                                                          │
    │ 1. generate DB creds (createPostgresCredentials)         │
    │ 2. fetch anon key ── getProjectApiKeys(reveal:true) ────▶│
    │ 3. apply migration 'ffmpeglab-init'                      │
    │    (init.sql + TENANT_SECRET_KEY) ──────────────────────▶│
    │ 4. apply migration 'ffmpeglab-permissions'               │
    │    (CREATE ROLE / GRANTs on render, pipeline, log_piece, │
    │     api_key, pgmq queues) ──────────────────────────────▶│
    │ 5. getPoolerConfig ─────────────────────────────────────▶│
    │                                                          │
    │ build SupabaseTenant record                              │
    │  { db creds, keys, host, region, S3 endpoint, flags }    │
    │──────────────────────────────▶│ write tenants/{u}/{p}    │
    │◀── newTenant ─────────────────│                          │
```

### Flow 4 – Connecting a Git Provider

```
Frontend        NestJS API            GitHub / GitLab            Vault
   │                │                       │                     │
   │ GET /git/login/github                  │                     │
   │───────────────▶│ code.getUri()         │                     │
   │◀─ redirectUri ─│                       │                     │
   │                │                       │                     │
   │ user authorises ──────────────────────▶│                     │
   │ redirect: GET /git/login/callback      │                     │
   │───────────────────────────────────────▶│ exchange code       │
   │                │◀── access token ──────│                     │
   │                │ GET /user, /user/emails│                    │
   │                │ find-or-create platform user (auth.users)   │
   │                │ save session ──────────────────────────────▶│ users/{id}/github-session
   │◀─ redirect to WEBAPP_HOST ?github=connected ────────────────  │
```

GitHub additionally supports the **App installation** path:

- `GET /git/login/github/install` → GitHub's installation screen
- `createAppJWT()` signs a short‑lived RS256 JWT with the App's private key (cached ~5 min)
- `createInstallationAccessToken()` exchanges it for an installation‑scoped token
- `PipelineService.getSessionForUser()` prefers the installation token for `github` and silently falls back to the stored OAuth session

GitLab uses a random `state` stored in the session (`session.gitlabState`) to bind the callback to the initiating browser.

### Flow 5 – Attaching a Pipeline

```
Client                PipelineService                  Git API / Vault
  │                        │                                │
  │ POST /git/pipeline     │                                │
  │ {platform, repoFullName, path, ref, projectId}          │
  │───────────────────────▶│ getSessionForUser(userId)      │
  │                        │───────────────────────────────▶│ Vault / App token
  │                        │ getRepo() – verify access      │
  │                        │ getFile(path, ref) – must exist│
  │                        │ getPipeline(projectId) – 409 if already attached
  │                        │ invite agent user (read)       │
  │                        │ write pipelines/{u}/{key} ────▶│
  │                        │ write pipelines/repoIndex/{key}│
  │◀── PipelineConfig ─────│                                │
```

`PipelineConfig` fields: `id`, `repoFullName`, `platform`, `path`, `ref`, `projectId`, `status` (`on`/`off`), `createdAt`, `updatedAt`, `lastCommitSha`.

`POST /git/repo` does the same but first calls `adapter.createRepo(..., autoInit: true)`.

`PUT /git/pipeline/:projectId` re‑validates `path`/`ref` against the remote and refreshes `lastCommitSha` when either changes.

### Flow 6 – Webhook → Migration

```
GitHub / GitLab                WebhookController            PipelineService
      │                              │                            │
      │ POST /git/webhook/github     │                            │
      │  X-Hub-Signature-256         │ verify HMAC(sha256)        │
      │─────────────────────────────▶│ (raw body required)        │
      │                              │ event === 'push' ?         │
      │                              │───────────────────────────▶│ applyMigrationFromWebhook(repo, sha)
      │                              │                            │ repoIndex → userId
      │                              │                            │ pipelines → config
      │                              │                            │ config.status === 'off' → reject
      │                              │                            │ getFile(config.path, config.ref)
      │                              │                            │ applyMigration(projectId, sql)
      │◀──── 200 {migration applied} │◀───────────────────────────│ update lastCommitSha
```

GitLab uses `X-Gitlab-Token` (shared secret) and the `Push Hook` event instead of HMAC.

---

## Vault Secrets Structure

All secrets are stored at paths scoped to the platform `userId`:

| Path | Content |
|---|---|
| `secret/users/{userId}/session` | `{ accessToken, refreshToken, created, expires }` — Supabase Connect |
| `secret/users/{userId}/key` | `{ secretKey }` – tenant service auth key (get-or-create) |
| `secret/users/{userId}/github-session` | `{ accessToken, refreshToken, created, expires }` |
| `secret/users/{userId}/github-installation` | `{ installationId, installationToken, created, expires }` |
| `secret/users/{userId}/gitlab-session` | `{ accessToken, refreshToken, created, expires }` |
| `secret/tenants/{userId}/{projectId}` | Full tenant record incl. DB creds, anon key, `TENANT_SECRET_KEY`, S3 config |
| `secret/pipelines/{userId}/{base64url(projectId)}` | `PipelineConfig` |
| `secret/pipelines/repoIndex/{base64url(repoFullName)}` | `{ userId }` — webhook → tenant lookup |

Repo/pipeline keys are `base64url` encoded so `owner/repo` names are safe as KV path segments.

The tenant record is the contract between this platform and everything downstream (VSO, Reloader, Helm chart):

```json
{
  "IS_SUPABASE_PLATFORM": true,
  "PIPELINES_API_ENABLED": true,
  "PLATFORM_HOST": "https://platform.ffmpeglab.com",
  "S3_ENDPOINT": "https://{projectId}.storage.supabase.co/storage/v1/s3",
  "S3_REGION": "eu-central-1",
  "SUPABASE_ANON_KEY": "eyJ...",
  "SUPABASE_HOST": "https://{projectId}.supabase.co",
  "SUPABASE_PROJECT_ID": "{projectId}",
  "TENANT_SECRET_KEY": "{password}",
  "TENANT_SERVICE_KEY": "",
  "TENANT_USER_ID": "{userId}",
  "TENANT_WORKER_LOGIN": "worker@ffmpeglab.com"
}
```

Every field becomes a key of the downstream Kubernetes Secret via `envFrom`. No variable name is hardcoded in the chart, so adding a field here requires no change there.

---

## API Endpoints

Unless noted, endpoints are protected by the `withSupabase` guard (`auth: 'user'`), which validates the Supabase JWT from the `Authorization` header and injects the user's claims. Login/callback endpoints use `auth: 'none'`.

### Platform & Tenants

| Method | Endpoint | Description |
|---|---|---|
| GET | `/platform/me` | Authenticated user info; also checks whether an OAuth2 session exists |
| GET | `/platform/organizations` | Lists all Supabase organizations the user belongs to |
| GET | `/platform/projects/:orgId` | Lists all projects within the given organization |
| GET | `/platform/tenant/:id` | Retrieves the tenant record (if provisioned) |
| PUT | `/platform/tenant/:id/:status` | Toggles `serviceStatus` (`"on"`/`"off"`); updates Vault |
| POST | `/platform/migration` | Applies an ad‑hoc `{ projectId, sql, name }` migration |
| GET | `/platform/connect` | Stores `session.user` and returns the Supabase Connect redirect URI |
| GET | `/platform/connect/project/:projectId/:chart` | Provisions a tenant (idempotent). Returns `{ status: 'on' }` |
| GET | `/platform/login` | Returns the OAuth2 redirect URI |
| GET | `/platform/login/redirect` | Same, as an HTTP redirect |
| GET | `/platform/oauth2/callback` | Exchanges code, stores session in Vault, redirects via magic link |

> Tenant endpoints use the `userId` from the JWT to scope all operations – users can only access their own tenants.

### Git Connections

| Method | Endpoint | Description |
|---|---|---|
| GET | `/git/login/:provider/init?projectId=` | Stores `projectId` in the session, returns the provider's OAuth URI (`github` \| `gitlab`) |
| GET | `/git/login/github` | GitHub OAuth redirect URI (`+ &allow_signup=true`) |
| GET | `/git/login/github/redirect` | HTTP redirect to GitHub OAuth |
| GET | `/git/login/github/install` | Redirects to the GitHub App installation screen |
| GET | `/git/login/callback` | GitHub OAuth callback; find‑or‑create user, save session |
| GET | `/git/login/installation/callback` | GitHub App installation callback (not yet wired to frontend) |
| GET | `/git/login/gitlab` | GitLab OAuth redirect URI (with `state`) |
| GET | `/git/login/gitlab/redirect` | HTTP redirect to GitLab OAuth (stores `redirectTo`) |
| GET | `/git/login/gitlab/callback` | GitLab OAuth callback; find‑or‑create user, save session |
| GET | `/git/login/gitlab/disconnect` | Revokes the stored GitLab token |

After a successful Git callback the user is redirected to
`{WEBAPP}/pipelines/pipeline/{projectId}/settings?{github|gitlab}=connected` when a
`projectId` was stored in the session, otherwise to `{WEBAPP}/editor?{github|gitlab}=connected`.
Errors redirect to `?status=error&reason=…`.

### Repos & Pipelines

| Method | Endpoint | Description |
|---|---|---|
| GET | `/git/whoami?provider=` | Provider profile for the connected account |
| GET | `/git/:platform/repos` | Lists repositories (100 per page) |
| GET | `/git/:platform/repos/:repo/contents/*?ref=` | Browses a directory at `ref` |
| POST | `/git/pipeline` | Attaches a pipeline to an existing repo |
| POST | `/git/repo` | Creates the repo (auto‑init) and attaches a pipeline |
| GET | `/git/pipelines` | Lists all pipelines for the user |
| GET | `/git/pipeline/:projectId` | Gets one pipeline config |
| PUT | `/git/pipeline/:projectId` | Updates `path` / `ref` / `status` (re‑validates against remote) |
| DELETE | `/git/pipeline/:projectId` | Detaches the pipeline and its repo index entry |

`platform` is one of `github`, `gitlab`, `gitlab.custom`; the adapter is built per request with
`CUSTOM_GITLAB_HOST`, `GITHUB_USER_AGENT`, `GITLAB_COM_AGENT_USER`, `GITLAB_AGENT_USER`.

### Webhooks

| Method | Endpoint | Auth |
|---|---|---|
| POST | `/git/webhook/github` | `X-Hub-Signature-256` HMAC over the raw body, `GITHUB_WEBHOOK_SECRET` |
| POST | `/git/webhook/gitlab` | `X-Gitlab-Token` compared to `GITLAB_WEBHOOK_SECRET` |

Both handle push events only; anything else returns `{ status: 'ignored' }`.

### Validator

| Method | Endpoint | Description |
|---|---|---|
| GET | `/validator/pipeline/:projectId/:userId` | Internal lookup of a pipeline config by project and user |

### Docs

- `GET /api` – Swagger UI (external `supabase.yml` component schemas are merged in)
- `GET /docs` – Scalar API reference for the same document

---

## Environment Variables

Create a `.env` file in the root:

```bash
# ============================================
# 1. PLATFORM SUPABASE (Auth & Management API)
# ============================================
SUPABASE_URL=https://your-platform-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key   # used by withSupabase guard
SUPABASE_SECRET_KEY=your_service_role_key       # used to validate JWTs / admin API
SUPABASE_JWKS_URL=https://your-platform-project.supabase.co/auth/v1/.well-known/jwks.json

# ============================================
# 2. PLATFORM DATABASE (TypeORM, schema auth)
# ============================================
DB_HOST=db.your-platform-project.supabase.co
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_db_password
DB_NAME=postgres

# ============================================
# 3. EXTERNAL PROJECT CONNECT (OAuth2)
# ============================================
SUPA_CONNECT_CLIENT_ID=your_client_id
SUPA_CONNECT_CLIENT_SECRET=your_client_secret

# ============================================
# 4. HASHICORP VAULT
# ============================================
VAULT_URL=https://vault.your-domain.com
VAULT_TOKEN=your_vault_token

# ============================================
# 5. SERVICE URLs & PORTS
# ============================================
PLATFORM_HOST=http://localhost:7001          # Your API server URL
WEBAPP_HOST=http://localhost:8080            # Your frontend URL (OAuth redirect)
FFMPEGLAB_PLATFORM_PORT=7001                 # Port for this service

# ============================================
# 6. SECURITY & SESSIONS
# ============================================
TOKEN_EXPIRE_TIME=3600                       # Supabase session expiry (s)
COOKIE_SECRET=your-strong-secret-here        # sign session cookies (min 32 chars)

# ============================================
# 7. GITHUB (OAuth app + GitHub App)
# ============================================
GITHUB_CLIENT_ID=your_oauth_client_id
GITHUB_CLIENT_SECRET=your_oauth_client_secret
GITHUB_APP_SLUG=ffmpeglab                    # used for /apps/{slug}/installations/new
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY_PATH=/run/secrets/github-app.pem   # preferred
# GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n..."  # fallback
GITHUB_WEBHOOK_SECRET=your_webhook_secret
GITHUB_TOKEN_EXPIRE_TIME=28800
GITHUB_USER_AGENT=ffmpeglabs

# ============================================
# 8. GITLAB (SaaS + self-hosted)
# ============================================
GITLAB_HOST=https://gitlab.com               # OAuth host for the SaaS flow
GITLAB_CLIENT_ID=your_gitlab_client_id
GITLAB_CLIENT_SECRET=your_gitlab_client_secret
GITLAB_WEBHOOK_SECRET=your_webhook_secret
GITLAB_TOKEN_EXPIRE_TIME=7200
CUSTOM_GITLAB_HOST=https://gitlab.ffmpeglab.com
GITLAB_AGENT_USER=ffmpeglabs                 # custom instance agent
GITLAB_COM_AGENT_USER=ffmpeglab1             # gitlab.com agent

# ============================================
# 9. DATABASE POOLER (for provisioning users)
# ============================================
SUPABASE_CLOUD_POSTGRES_POOLER_URL=.pooler.supabase.com
SUPABASE_CLOUD_POSTGRES_POOLER_PORT=6543
```

| Variable | Purpose | Required |
|---|---|---|
| `SUPABASE_URL` | Platform Supabase project URL | ✅ Yes |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable key for the `withSupabase` guard | ✅ Yes |
| `SUPABASE_SECRET_KEY` | Service role key (JWT validation, admin user creation) | ✅ Yes |
| `SUPABASE_JWKS_URL` | JWKS URL for JWT verification | ✅ Yes |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | Platform Postgres (`auth.users` via TypeORM) | ✅ Yes |
| `SUPA_CONNECT_CLIENT_ID` | OAuth2 client ID from Supabase Connect | ✅ Yes |
| `SUPA_CONNECT_CLIENT_SECRET` | OAuth2 client secret | ✅ Yes |
| `VAULT_URL` | HashiCorp Vault server address | ✅ Yes |
| `VAULT_TOKEN` | Vault authentication token | ✅ Yes |
| `PLATFORM_HOST` | Public URL of this API (OAuth2 redirects) | ✅ Yes |
| `WEBAPP_HOST` | Frontend URL (post‑OAuth redirect target) | ✅ Yes |
| `FFMPEGLAB_PLATFORM_PORT` | Port the server listens on (default 7001) | ❌ Optional |
| `TOKEN_EXPIRE_TIME` | Supabase session expiry, seconds (default 3600) | ❌ Optional |
| `COOKIE_SECRET` | Cookie signing secret (min 32 chars) | ✅ Yes |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth web app | ✅ Yes (for GitHub) |
| `GITHUB_APP_SLUG` | GitHub App slug for the install URL | ✅ Yes (for GitHub) |
| `GITHUB_APP_ID` | GitHub App ID (JWT issuer) | ✅ Yes (for GitHub) |
| `GITHUB_APP_PRIVATE_KEY_PATH` *or* `GITHUB_APP_PRIVATE_KEY` | App private key (file preferred; `\n` unescaped) | ✅ Yes (for GitHub) |
| `GITHUB_WEBHOOK_SECRET` | HMAC secret for `/git/webhook/github` | ✅ Yes (for webhooks) |
| `GITHUB_TOKEN_EXPIRE_TIME` | Assumed GitHub OAuth token lifetime, s (default 28800) | ❌ Optional |
| `GITHUB_USER_AGENT` | Agent username invited to repos | ❌ Optional |
| `GITLAB_HOST` | GitLab OAuth host (default `https://gitlab.com`) | ✅ Yes (for GitLab) |
| `GITLAB_CLIENT_ID` / `GITLAB_CLIENT_SECRET` | GitLab OAuth app | ✅ Yes (for GitLab) |
| `GITLAB_WEBHOOK_SECRET` | Token for `/git/webhook/gitlab` | ✅ Yes (for webhooks) |
| `GITLAB_TOKEN_EXPIRE_TIME` | Assumed GitLab token lifetime, s (default 7200) | ❌ Optional |
| `CUSTOM_GITLAB_HOST` | Self‑hosted GitLab API base | ❌ Optional |
| `GITLAB_AGENT_USER` / `GITLAB_COM_AGENT_USER` | Agent users per GitLab flavour | ❌ Optional |
| `SUPABASE_CLOUD_POSTGRES_POOLER_URL` / `_PORT` | Pooler hostname suffix and port | ✅ Yes |

Secrets can also be supplied via file: `utils.ts` exports
`getSecretFromEnvOrFile(secretEnvName, fileEnvName)`, which prefers reading the file
path from `*_FILE` and falls back to the raw env var (throw if neither is set).

---

## Getting Started

### Prerequisites

- Node.js (v22 or newer)
- HashiCorp Vault (self-hosted or cloud)
- Two Supabase projects:
  - **Platform Supabase** – handles authentication for your extension's users.
  - **External Supabase** – the user's own project (connected via OAuth2).
- Supabase Connect configured for OAuth2.
- A GitHub App and/or GitLab OAuth application if you want Git integrations.
- For cluster deployment: a Kubernetes cluster with VSO and Reloader installed (see below).

### Installation

```bash
git clone https://github.com/ffmpeglab/platform.git my-extension
cd my-extension
npm install
npm run build
npm start
```

The TypeORM datasource (`data-source.ts`) uses `schema: 'auth'`, `synchronize: false` and the
single `Users` entity — it reads/writes the platform Supabase `auth.users` table.

### Docker

```bash
docker build -t my-extension .
docker run -p 7001:7001 --env-file .env my-extension
```

### Development

```bash
npm run start:dev   # watch mode
npm run lint
npm run format
npm test
```

The session middleware is configured with `secure: true` and `sameSite: 'none'`, so browsers
will only send the cookie over HTTPS. Use a TLS-terminating proxy (or a tunnel) in development
when exercising the OAuth flows.

---

## Repository Layout

```
src/
├── app.module.ts          # TypeORM + controllers + providers
├── main.ts                # bootstrap, Swagger (/api), Scalar (/docs), session, CORS
├── config.ts              # env → typed config, Vault client, supabaseEnv
├── data-source.ts         # TypeORM DataSource for migrations/CLI
├── types.ts               # DTOs & shared interfaces (PipelineConfig, SupabaseTenant, …)
├── utils.ts               # secret-from-env-or-file, DB creds, init.sql loader
├── model/user.entity.ts   # Users (auth.users)
├── supabase/              # Supabase Connect, tenant provisioning, sessions
├── git/                   # GitHub/GitLab OAuth, GitHub App JWT, webhooks
└── pipelines/             # PipelineController/Service, ValidatorController
init.sql                   # tenant bootstrap SQL (pgmq queues, tables)
supabase.yml               # external OpenAPI component schemas merged into /api
```

---

## Kubernetes Deployment — VSO + Reloader

The platform does not deploy workloads itself. It writes tenant records into Vault; the **Vault Secrets Operator (VSO)** reads them and produces Kubernetes Secrets; one Helm release of the FFmpegLab server runs per tenant. **[Reloader](https://github.com/stakater/Reloader)** watches those Secrets and rolls the workloads automatically whenever a tenant's credentials change — no manual restarts, no stale credentials.

```
Platform                Vault                Cluster
   │                      │                      │
   │ createTenant()       │                      │
   │─────────────────────▶│ write tenants/{u}/{p}│
   │                      │                      │
   │                      │◀── auth (K8s SA) ────│ VSO
   │                      │── tenant JSON ──────▶│ K8s Secret
   │                      │                      │
   │                      │                      │ Reloader watches Secret
   │                      │                      │   ├─ on create/update ─▶ rollout
   │                      │                      │ helm upgrade --install
   │                      │                      │ (one release = one tenant)
```

This closes the credential-rotation loop end to end:

> Platform rotates a tenant's credentials in Vault → VSO updates the K8s Secret → Reloader detects the change → pods roll → the instance is running with fresh credentials. Zero manual intervention.

### Responsibility boundary

| Owns | What |
|---|---|
| **This platform** | Creating tenants, writing their records into Vault |
| **VSO** | Reading the tenant record from Vault, producing the Secret |
| **Reloader** | Watching that Secret, rolling workloads when it changes |
| **The chart** | Deployments, Service, storage, health checks |
| **deploy.sh** | Applying operator resources and installing the chart |
| **Cluster owner** | The cluster itself, and storage that supports it |

> The FFmpegLab deployment never creates a tenant. It receives one — and re-receives it automatically whenever it changes.

### Installing the operators

```bash
# Vault Secrets Operator
helm repo add hashicorp https://helm.releases.hashicorp.com
helm install vault-secrets-operator hashicorp/vault-secrets-operator \
  --namespace vault-secrets-operator --create-namespace \
  --values deploy/vso/values.yaml \
  --set defaultVaultConnection.address=https://<your-vault>

# Reloader
helm repo add stakater https://stakater.github.io/stakater-charts
helm repo update
helm install reloader stakater/reloader
```

### Connecting an external Vault (recommended)

When Vault runs outside the cluster, configure its Kubernetes auth method with explicit reviewer credentials so it can validate service-account tokens:

```bash
  kubectl create serviceaccount vault-reviewer -n vault-secrets-operator
  kubectl create clusterrolebinding vault-reviewer-binding     --clusterrole=system:auth-delegator --serviceaccount=vault-secrets-operator:vault-reviewer
  TOKEN_REVIEWER_JWT=$(kubectl get secret vault-reviewer-token -n vault-secrets-operator -o jsonpath='{.data.token}' | base64 --decode)
```

```bash
vault write auth/kubernetes/config \
    kubernetes_host="https://10.0.0.2:6443" \
    token_reviewer_jwt="${TOKEN_REVIEWER_JWT}" \
    disable_iss_validation=true \
    disable_local_ca_jwt=true \
    kubernetes_ca_cert="-----BEGIN CERTIFICATE-----
MIIDHDCCAgSgAwIBAgIRAOvAAqfto/yAz18axhiAeCkwDQYJKoZIhvcNAQELBQAw
GDEWMBQGA1UEAxMNa3ViZXJuZXRlcy1jYTAeFw0yNjA4MjIyMzA0NTRaFw00NjA4
MjIyMzA0NTRaMBgxFjAUBgNVBAMTDWt1YmVybmV0ZXMtY2EwggEiMA0GCSqGSIb3
DQEBAQUAA4IBDwAwggEKAoIBAQCan4QmLIZPmJUQ2FeECbQ8ah0NxxVU67dBtOQA
XnnMsIpVixbshWErRWqasQihfzr78xh71suJqenrC/ZBlVNMJ/JfdpCiFYdFNwQb
X9GaAOq5EQy6oE/6eSVC5s80dW5zjW+TFkUwV7smTmmIlwzYgmCvhOmT0jeYCCTe
WBExI91uSHJqTe5oLG8NFyE6tUhY9X5JW2HuI/8vtJ0l6ReIZJp7IjaEN2bge+eB
Rtsk3bzh5eS3P8RYnvx6QTzsicetuhIHJAzAqyXxzeRPmaRHQmtbIOZPQ5opoZa2
XxIRtlwqZ/08JBAMWIyGfpUz3Bx9Rp7crHFSEV4Cffvr2N4bAgMBAAGjYTBfMA4G
A1UdDwEB/wQEAwIChDAdBgNVHSUEFjAUBggrBgEFBQcDAgYIKwYBBQUHAwEwDwYD
VR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUb2gUjcjaIKHi+uoqJt7IHf5HzV0wDQYJ
KoZIhvcNAQELBQADggEBAEWVjItSSmEZSp0z0pvkLWQaIt8Bnm6Fn4LzjCplAJrh
Ji879yCJuoA84q74zlg/DWBqxIz7oW/idej5zFclNs9fj4f6vJThi2L9iOVRz+cy
WpIY5UDTczCx7LZLCVMTcgzuS1cL2D2Fg9ebgNO3JqkcN3LjC/JzMF8BmxaDX9n8
XZc37doyq4dPgswlSwY3URs6tOW4FGYhv72nLndsg0WmnpEb+cqPsG0qjol+zeIF
E0dOQkdsN9CmLffsqCFD3O26M3FWlb7ab/+9f39yHU1Agy0TonN8C9X0HHAOMxzX
RSv2UiTcwQK24inLFtKLb27dJHzZBzakmeiJH9hkQ7E=
-----END CERTIFICATE-----"
```

Then bind a role to the service account VSO authenticates as:

```bash
vault policy write ffmpeglab-tenants - <<'HCL'
path "secret/data/tenants/*" {
  capabilities = ["read", "list"]
}
HCL

vault write auth/kubernetes/role/ffmpeglab \
  bound_service_account_names=ffmpeglab-vault \
  bound_service_account_namespaces=ffmpeglab \
  policies=ffmpeglab-tenants \
  ttl=1h
```

### To run the TF you would need to setup also the External Secrets Operator (ESO)

First we need a role
```sh
vault write auth/kubernetes/role/external-secrets \
  bound_service_account_names=external-secrets \
  bound_service_account_namespaces=external-secrets \
  policies=ffmpeglab-tenants \
  ttl=1h
```

Then lets install the module
```sh
helm repo add external-secrets https://charts.external-secrets.io 2>/dev/null
helm repo update

helm install external-secrets external-secrets/external-secrets \
  --namespace external-secrets --create-namespace \
  --version 2.9.0 \
  --set installCRDs=true
```

add this chart
```yml
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore
metadata:
  name: vault-backend
spec:
  provider:
    vault:
      server: https://vault.ffmpeglab.com   # no trailing slash
#      caBundle: <base64 CA cert>                   # only if self-signed TLS
      path: secret                                 # KV v2 mount name
      version: v2
      auth:
        kubernetes:
          mountPath: kubernetes                    # where kubernetes auth is enabled
          role: external-secrets
```

we apply it and check the store
```sh
kubectl apply -f external-secrets.yml
kubectl get clustersecretstore vault-backend    # wait for STATUS: True
```


Both belong to whoever administers Vault — a deploy-time role cannot enable auth methods.

### Wiring Reloader into the workload

The chart annotates each Deployment so Reloader picks up changes to the tenant Secret:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ffmpeglab-api
  annotations:
    reloader.stakater.com/auto: "true"        # roll on any referenced Secret/ConfigMap change
spec:
  template:
    spec:
      containers:
        - name: api
          image: ffmpeglab/server:0.4.1
          envFrom:
            - secretRef:
                name: ffmpeglab-tenant        # produced by VSO from the Vault record
```

Notes:

- `reloader.stakater.com/auto: "true"` is sufficient here — every component consumes the same tenant Secret via `envFrom`, so any field change triggers a rollout of exactly the affected release.
- Because one release = one tenant, a rotated credential only rolls *that* tenant's pods — multi-tenant blast radius is contained by design.
- The chart's existing `maxSurge: 0` rolling strategy still applies during Reloader-triggered rollouts, protecting the database connection cap.
- If you run GitOps (ArgoCD/Flux), consider `--reload-strategy=annotations` on the Rel controller to avoid sync drift.
- If several tenant fields are updated at once, you can add `deployment.reloader.stakater.com/pause-period: "5m"` to debounce back-to-back rollouts.

### One release = one instance

The application binds one process to one database connection and one queue at startup. It cannot serve two databases. Multi-tenancy therefore lives in the deployment layer: another tenant means another release of the same chart, not a configuration change inside a running one. That is why the chart knows nothing about tenants – it takes its credentials from a Secret that VSO produced from the record this platform wrote, and Reloader keeps it current.

See `deploy/docs/architecture.md` in the server repository for the full runtime architecture (api / render / file / logs roles, pgmq queues, shared document directory).

---

## Deployment Behind nginx

The platform is designed to be deployed behind a reverse proxy, typically nginx, which handles routing, CORS headers, and domain restrictions. All services (API, Platform, Supabase) are served from a single domain, preventing cross-origin issues and centralising access control.

```nginx
upstream api {
    server ${FFMPEGLAB_API_FQDN};
}

upstream platform {
    server ${FFMPEGLAB_PLATFORM_FQDN};
}

upstream supabase {
    server ${SUPABASE_FQDN};
}

server {
    listen ${FFMPEGLAB_UI_PORT};
    server_name frontend;
    root /usr/share/nginx/html;

    # Security headers – enforce cross-origin isolation
    add_header cross-origin-embedder-policy "require-corp";
    add_header cross-origin-opener-policy "cross-origin";
    add_header cross-origin-resource-policy "cross-origin";

    location / { try_files $${ESCAPED_URI} /webapp/index.html; }
    location /webapp/ { try_files $${ESCAPED_URI} /webapp/index.html; }
    location = /config.json { try_files $${ESCAPED_URI} $${ESCAPED_URI}/ /webapp/config.json; }
    location = /templates.json { try_files $${ESCAPED_URI} $${ESCAPED_URI}/ /webapp/templates.json; }

    location /auth/    { proxy_pass http://supabase; }
    location /rest/    { proxy_pass http://supabase; }
    location /storage/ { proxy_pass http://supabase; }
    location /platform/ { proxy_pass http://platform; }

    location /api/       { proxy_pass http://api; }
    location /renders/   { proxy_pass http://api; }
    location /files/     { proxy_pass http://api; }
    location /pipelines/ { proxy_pass http://api; }
}
```

Why this setup:

- **Single-domain architecture** – path-based routing eliminates CORS preflight requests and simplifies client-side configuration.
- **Security headers** – strict cross-origin isolation required for features like `SharedArrayBuffer`.
- **Restricted domain** – individual services are never exposed directly; only the approved frontend can reach them.

When deploying your own extension based on this template, point the `platform` upstream at your instance of this service and adjust or remove the other location blocks as needed. If you expose Git and pipeline routes through the same host, remember to route `/git/` and `/validator/` to the `platform` upstream as well — `/git/webhook/*` in particular must bypass any body-rewriting layer so signature verification sees the exact bytes GitHub sent.

---

## Customising for Your Extension

- **Add business logic** – extend or replace `SupabaseService`.
- **Add new endpoints** – create additional controllers; guard them with `withSupabase({ auth: 'user' | 'none', env: supabaseEnv })`.
- **Adjust OAuth2 scopes** – Supabase Connect scopes live in `config.ts`; GitLab scopes in `git/gitlab-auth.ts`; GitHub scopes in `git/github-auth.ts`.
- **Extend tenant provisioning** – e.g., create custom schemas, set up RLS policies, or initialise tables when a tenant is created (add to `init.sql`).
- **Add a Git provider** – implement the `git-adapter` interface and add it to the adapter factory in `PipelineService`.
- **Add tenant record fields** – any new field you write into the tenant record automatically reaches the deployed instance as an environment variable via VSO + `envFrom`, and Reloader will roll the pods when it changes.

---

## Key Design Properties

- **Idempotency everywhere** – tenant creation checks Vault first; the service key is get-or-create; migrations are safe to retry; attaching a pipeline to a project that already has one returns `pipeline_already_attached`.
- **Zero secrets in app state** – all tokens and credentials live only in Vault; the API is stateless (session cookies carry only OAuth `state` and a pending `projectId`).
- **Per-tenant isolation** – dedicated Postgres role per `(userId, projectId)` pair, scoped by the JWT-derived userId.
- **Self-healing sessions** – expired Supabase and GitLab OAuth tokens are refreshed transparently; GitHub prefers fresh installation tokens over stored OAuth tokens.
- **Least-privilege Git access** – the agent user is invited with `read` on the repo; the App installation token is cached and re-minted only when older than an hour.
- **Self-healing deployments** – credential rotation flows from Vault through VSO to Reloader-triggered rollouts without human action.
- **Clean hand-off** – the tenant record in Vault is the single contract between provisioning (here) and deployment (Kubernetes).

---

## Known Gaps

Worth fixing before relying on the pipeline flow in production:

- **Raw-body capture is commented out** in `main.ts`. `/git/webhook/github` requires `req.rawBody` for HMAC verification and will answer `400 Missing raw body` until the `express.json({ verify })` middleware is re-enabled. Make sure it is mounted *before* Nest's own body parser and that the route is excluded from any JSON pre-parsing.
- **Pipeline Vault key consistency.** `attachPipeline` writes `pipelines/{userId}/{key(projectId)}`, while `applyMigrationFromWebhook` rewrites the config at `pipelines/{userId}/{key(repoFullName)}` and `detachPipeline` deletes `pipelines/repoIndex/{key(projectId)}` instead of the repo key. These should all use the same `projectId`-based path and the repo index should be deleted by `repoFullName`.
- **`getPipeline(userId, projectId)` per project.** A user can only hold one pipeline per Supabase project; the webhook lookup additionally scans `listPipelinesForUser` by `repoFullName`, so two projects cannot share a repo.
- **`GET /git/login/installation/callback` throws** (`installation_callback_needs_frontend_link`) — the installation ID is not yet persisted, so the App path is only usable once the OAuth session exists.
- **`platform` / `ref` semantics.** `POST /git/pipeline` documents `path` as a pipeline YAML, but the webhook applies the file's contents as SQL. Decide on one and validate the extension accordingly.
- **`validator/pipeline/...` is unauthenticated** — it exposes pipeline configs by `(projectId, userId)` and should be guarded or restricted to internal traffic.

---

## License

MIT License – see [LICENSE](LICENSE).

## Links

- Website: [opentenant.org](https://opentenant.org)
- GitHub: [github.com/opentenant/platform](https://github.com/opentenant/platform)
- Documentation: [platform.opentenant.org/docs](https://platform.opentenant.org/docs)

Built with ❤️ by the OpenTenant team. Open source, self-hostable, and privacy-first.
