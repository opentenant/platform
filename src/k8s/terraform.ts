import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { vaultAddress, vaultClientConfig, vaultToken } from '../config';

export interface TfRunOptions {
  modulePath: string;
  workDir: string;
  kubeconfig: string;
  vars: Record<string, string>;
  planOnly: boolean;
  timeoutMs: number;
  onLog: (chunk: string) => void;
  /**
   * Identifies this (user, cluster) pair inside the remote state bucket,
   * e.g. `${userId}/${clusterId}`. Required when TF_STATE_S3_BUCKET is set.
   */
  stateKey?: string;
}

export interface TfRunResult {
  exitCode: number;
  output: string;
}

const MAX_OUTPUT = 64 * 1024;

// ---------------------------------------------------------------------------
// Remote state (S3 backend)
//
// Enabled by setting TF_STATE_S3_BUCKET. Everything else is optional:
//   TF_STATE_S3_REGION          default us-east-1
//   TF_STATE_S3_PREFIX          default "opentenant"
//   TF_STATE_S3_ENDPOINT        set for S3-compatible stores (MinIO, R2, Ceph…);
//                               also switches on path-style + the skip_* flags
//   TF_STATE_S3_USE_LOCKFILE    default true (S3-native locking, needs Terraform >= 1.10)
//   TF_STATE_S3_SKIP_CHECKSUM   set "true" for stores that reject the newer checksums
//   TF_STATE_S3_ACCESS_KEY / TF_STATE_S3_SECRET_KEY
//                               static credentials; otherwise the standard AWS_*
//                               variables / IRSA / instance profile are used
// ---------------------------------------------------------------------------

interface S3Backend {
  bucket: string;
  key: string;
  region: string;
  endpoint?: string;
  useLockfile: boolean;
  skipChecksum: boolean;
}

function resolveS3Backend(stateKey?: string): S3Backend | undefined {
  const bucket = process.env.TF_STATE_S3_BUCKET;
  if (!bucket) return undefined;
  if (!stateKey) {
    throw new Error('stateKey is required when TF_STATE_S3_BUCKET is set');
  }
  const prefix = (process.env.TF_STATE_S3_PREFIX ?? 'opentenant').replace(
    /^\/+|\/+$/g,
    '',
  );
  return {
    bucket,
    key: [prefix, stateKey, 'terraform.tfstate'].filter(Boolean).join('/'),
    region: process.env.TF_STATE_S3_REGION || 'us-east-1',
    endpoint: process.env.TF_STATE_S3_ENDPOINT || undefined,
    useLockfile: process.env.TF_STATE_S3_USE_LOCKFILE !== 'false',
    skipChecksum: process.env.TF_STATE_S3_SKIP_CHECKSUM === 'true',
  };
}

/** Partial backend config, passed with `terraform init -backend-config=backend.hcl`. */
function renderBackendHcl(b: S3Backend): string {
  const q = JSON.stringify; // JSON strings are valid HCL strings
  const lines = [
    `bucket = ${q(b.bucket)}`,
    `key = ${q(b.key)}`,
    `region = ${q(b.region)}`,
    'encrypt = true',
  ];
  if (b.endpoint) {
    lines.push(
      `endpoints = { s3 = ${q(b.endpoint)} }`,
      'use_path_style = true',
      'skip_credentials_validation = true',
      'skip_requesting_account_id = true',
      'skip_metadata_api_check = true',
      'skip_region_validation = true',
    );
  }
  if (b.skipChecksum) lines.push('skip_s3_checksum = true');
  return lines.join('\n') + '\n';
}

export class TerraformRunner {
  async run(opts: TfRunOptions): Promise<TfRunResult> {
    await fs.mkdir(opts.workDir, { recursive: true, mode: 0o700 });
    await this.syncModule(opts.modulePath, opts.workDir);

    const pluginCacheDir = process.env.TF_PLUGIN_CACHE_DIR;

    if (pluginCacheDir) {
      await fs.mkdir(pluginCacheDir, { recursive: true, mode: 0o700 });
    }

    const kubeconfigPath = path.join(opts.workDir, '.kubeconfig');
    await fs.writeFile(kubeconfigPath, opts.kubeconfig, { mode: 0o600 });

    const env: NodeJS.ProcessEnv = {
      KUBECONFIG: kubeconfigPath,
      TF_VAR_kubeconfig_path: kubeconfigPath,
      TF_IN_AUTOMATION: '1',
      TF_INPUT: '0',
      TF_CLI_ARGS: '-no-color',
      TF_VAR_vault_address: vaultAddress,
      TF_VAR_vault_token: vaultToken,
      TF_VAR_tenant_mount: process.env.TENANT_MOUNT ?? 'secret',
      TF_VAR_tenant_prefix: process.env.TENANT_PREFIX ?? 'tenants',
      TF_VAR_namespace_prefix: process.env.NAMESPACE_PREFIX ?? 'opentenant-',
      TF_VAR_cluster_secret_store_name:
        process.env.CLUSTER_SECRET_STORE_NAME ?? 'vault-backend',
    };
    for (const [k, v] of Object.entries(opts.vars)) {
      env[`TF_VAR_${k}`] = v;
    }

    // ---- state backend: remote S3 or local ----
    const backend = resolveS3Backend(opts.stateKey);
    const backendFile = path.join(opts.workDir, 'backend.tf');
    const backendConfigFile = path.join(opts.workDir, 'backend.hcl');
    const markerFile = path.join(opts.workDir, '.opentenant-backend');

    if (backend) {
      await fs.writeFile(backendFile, 'terraform {\n  backend "s3" {}\n}\n');
      await fs.writeFile(backendConfigFile, renderBackendHcl(backend), {
        mode: 0o600,
      });

      // Credentials: forward the ambient AWS_* variables (IRSA, profiles, …)
      // and let explicit static keys win. The environment is built from
      // scratch, so nothing else reaches terraform.
      for (const [k, v] of Object.entries(process.env)) {
        if (k.startsWith('AWS_') && v !== undefined) env[k] = v;
      }
      if (
        process.env.TF_STATE_S3_ACCESS_KEY &&
        process.env.TF_STATE_S3_SECRET_KEY
      ) {
        env.AWS_ACCESS_KEY_ID = process.env.TF_STATE_S3_ACCESS_KEY;
        env.AWS_SECRET_ACCESS_KEY = process.env.TF_STATE_S3_SECRET_KEY;
      }
    } else {
      // The work dir persists between runs: drop a backend left by a previous run.
      await fs.rm(backendFile, { force: true });
      await fs.rm(backendConfigFile, { force: true });
    }

    // If the backend changed since the last init (local → S3, or back), copy
    // the existing state across instead of failing or starting from scratch.
    const desired = backend ? `s3:${backend.bucket}/${backend.key}` : 'local';
    const previous = await fs
      .readFile(markerFile, 'utf8')
      .then((s) => s.trim())
      .catch(() => undefined);
    const migrate =
      previous !== desired && !(previous === undefined && desired === 'local');

    let output = '';
    const onData = (chunk: string) => {
      output += chunk;
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
      opts.onLog(chunk);
    };

    if (backend) {
      onData(`[state] s3://${backend.bucket}/${backend.key}\n`);
    }
    if (migrate) {
      onData(
        `[state] backend changed (${previous ?? 'none'} → ${desired}), migrating existing state\n`,
      );
    }

    const initArgs = ['init', '-input=false'];
    if (backend) initArgs.push('-backend-config=backend.hcl');
    if (migrate) initArgs.push('-migrate-state', '-force-copy');

    const init = await this.exec(
      `terraform`,
      initArgs,
      opts.workDir,
      env,
      onData,
      opts.timeoutMs,
    );
    if (init.exitCode !== 0) {
      return { exitCode: init.exitCode, output };
    }
    await fs.writeFile(markerFile, desired + '\n');

    const applyArgs = opts.planOnly
      ? ['plan', '-input=false', '-detailed-exitcode']
      : ['apply', '-input=false', '-auto-approve'];
    const apply = await this.exec(
      'terraform',
      applyArgs,
      opts.workDir,
      env,
      onData,
      opts.timeoutMs,
    );

    return { exitCode: apply.exitCode, output };
  }

  private async syncModule(src: string, dst: string): Promise<void> {
    await fs.cp(src, dst, {
      recursive: true,
      force: true,
      filter: (p) => {
        const base = path.basename(p);
        // Never overwrite terraform's own state / provider cache.
        if (base.startsWith('.terraform')) return false;
        if (base.endsWith('.tfstate') || base.endsWith('.tfstate.backup')) {
          return false;
        }
        return true;
      },
    });
  }

  private exec(
    cmd: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    onData: (s: string) => void,
    timeoutMs: number,
  ): Promise<{ exitCode: number }> {
    // Log variable NAMES only: the environment carries the Vault token and,
    // with remote state, S3 credentials.
    console.info('spawning terraform', { cmd, args, env: Object.keys(env) });
    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        onData(`\n[timeout] killing terraform after ${timeoutMs}ms\n`);
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout?.on('data', (b: Buffer) => onData(b.toString()));
      child.stderr?.on('data', (b: Buffer) => onData(b.toString()));
      child.on('error', (err) => {
        clearTimeout(timer);
        onData(`\n[spawn error] ${err.message}\n`);
        resolve({ exitCode: -1 });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? -1 });
      });
    });
  }
}
