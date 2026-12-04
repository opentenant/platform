import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AppsV1Api,
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
} from '@kubernetes/client-node';

import { vaultAddress, vaultToken } from '../config';
import { K8sService } from './k8s.service';
import { EsoPodStatusDTO, EsoStatusDTO, InstallEsoDTO } from './types';

const DEFAULTS = {
  namespace: 'external-secrets',
  version: '0.18.2',
  storeName: 'vault-backend',
  serviceAccount: 'external-secrets',
  kvMount: 'secret',
  authMount: 'kubernetes',
  tokenSecret: 'vault-token',
} as const;

@Injectable()
export class EsoService {
  private readonly logger = new Logger(EsoService.name);

  constructor(private readonly k8s: K8sService) {}

  // ---------------------------------------------------------------- status
  async getStatus(
    userId: string,
    clusterId: string,
    namespace: string = DEFAULTS.namespace,
    storeName: string = DEFAULTS.storeName,
  ): Promise<EsoStatusDTO> {
    const kc = await this.k8s.getKubeConfigFor(userId, clusterId);
    const status: EsoStatusDTO = {
      installed: false,
      ready: false,
      namespace,
      storeName,
    };

    try {
      const apps = kc.makeApiClient(AppsV1Api);
      const core = kc.makeApiClient(CoreV1Api);

      // 1. Deployment (installed via Helm → name is 'external-secrets')
      try {
        const deploy = await apps.readNamespacedDeployment({
          name: 'external-secrets',
          namespace,
        });
        status.installed = true;
        const desired = deploy.spec?.replicas ?? 1;
        const ready = deploy.status?.readyReplicas ?? 0;
        status.ready = ready >= desired && ready > 0;
        status.version =
          deploy.metadata?.labels?.['app.kubernetes.io/version'] ??
          deploy.metadata?.labels?.['helm.sh/chart'];
      } catch (err: any) {
        const code = err?.response?.statusCode ?? err?.code;
        if (code !== 404) throw err;
      }

      // 2. Pods (fallback for non-Helm installs and a readiness signal)
      try {
        const pods = await core.listNamespacedPod({ namespace });
        status.pods = (pods.items ?? []).map<EsoPodStatusDTO>((p) => ({
          name: p.metadata?.name ?? '',
          ready:
            (p.status?.containerStatuses ?? []).length > 0 &&
            (p.status?.containerStatuses ?? []).every((c) => c.ready),
          phase: p.status?.phase ?? 'Unknown',
        }));
        if (status.pods.length && !status.installed) {
          status.installed = true;
          status.ready = status.pods.every(
            (p) => p.ready && p.phase === 'Running',
          );
        }
      } catch (err: any) {
        const code = err?.response?.statusCode ?? err?.code;
        if (code !== 404) throw err;
      }

      // 3. ClusterSecretStore (only after CRDs are installed)
      try {
        const custom = kc.makeApiClient(CustomObjectsApi);
        const stores: any = await custom.listClusterCustomObject({
          group: 'external-secrets.io',
          version: 'v1',
          plural: 'clustersecretstores',
        });
        const store = (stores.items ?? []).find(
          (s: any) => s.metadata?.name === storeName,
        );
        if (store) {
          const cond = (store.status?.conditions ?? []).find(
            (c: any) => c.type === 'Ready',
          );
          status.storeReady = cond?.status === 'True';
          status.storeMessage = cond?.message;
        }
      } catch {
        // CRD not installed yet, or caller lacks RBAC. Not fatal for status.
      }
    } catch (err) {
      status.message = err instanceof Error ? err.message : String(err);
    }

    return status;
  }

  // -------------------------------------------------------------- install
  async install(
    userId: string,
    clusterId: string,
    dto: InstallEsoDTO,
  ): Promise<EsoStatusDTO> {
    const cluster = await this.k8s.readCluster(userId, clusterId);
    const namespace = dto.namespace ?? DEFAULTS.namespace;
    const version = dto.version ?? DEFAULTS.version;
    const storeName = dto.storeName ?? DEFAULTS.storeName;
    const serviceAccount = dto.serviceAccount ?? DEFAULTS.serviceAccount;
    const kvMount = dto.vaultKvMount ?? DEFAULTS.kvMount;
    const authMount = dto.vaultAuthMount ?? DEFAULTS.authMount;
    const useJwt = dto.useJwtAuth ?? false;

    // URL ESO uses to reach Vault (no /v1 suffix).
    const vaultUrlCluster =
      dto.vaultUrl ?? process.env.VAULT_URL_CLUSTER ?? vaultAddress;
    if (!vaultUrlCluster) {
      throw new BadRequestException('vault_url_cluster_not_configured');
    }
    if (!vaultToken) {
      throw new BadRequestException('vault_token_not_configured');
    }

    // Write kubeconfig to a private temp file so helm/kubectl can use it.
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eso-'));
    const kubeconfigPath = path.join(tmpDir, 'config');
    await fs.writeFile(kubeconfigPath, cluster.kubeconfig, { mode: 0o600 });

    try {
      // 1. Install / upgrade ESO (idempotent via 'helm upgrade --install').
      const before = await this.getStatus(
        userId,
        clusterId,
        namespace,
        storeName,
      );
      if (!before.installed) {
        this.logger.log(`installing ESO ${version} into ${namespace}`);
        await this.run(
          'helm',
          [
            'repo',
            'add',
            'external-secrets',
            'https://charts.external-secrets.io',
          ],
          { KUBECONFIG: kubeconfigPath },
        );
        await this.run('helm', ['repo', 'update'], {
          KUBECONFIG: kubeconfigPath,
        });
        await this.run(
          'helm',
          [
            'upgrade',
            '--install',
            'external-secrets',
            'external-secrets/external-secrets',
            '--namespace',
            namespace,
            '--create-namespace',
            '--version',
            version,
            '--set',
            'installCRDs=true',
            '--wait',
            '--timeout',
            '5m',
          ],
          { KUBECONFIG: kubeconfigPath },
        );
      }

      // 2. Configure ESO → Vault auth.
      let storeSpec: Record<string, unknown>;
      if (useJwt) {
        if (!dto.vaultRole) {
          throw new BadRequestException('vaultRole_required_for_jwt_auth');
        }
        this.logger.log(
          `configuring Vault kubernetes auth (role=${dto.vaultRole})`,
        );
        const kc = this.k8s.loadKubeConfig(cluster.kubeconfig);
        await this.configureVaultKubernetesAuth({
          kc,
          namespace,
          serviceAccount,
          vaultRole: dto.vaultRole,
          vaultAuthMount: authMount,
          vaultKvMount: kvMount,
        });
        storeSpec = {
          provider: {
            vault: {
              server: vaultUrlCluster,
              path: kvMount,
              version: 'v2',
              auth: {
                kubernetes: {
                  mountPath: authMount,
                  role: dto.vaultRole,
                  serviceAccountRef: {
                    name: serviceAccount,
                    namespace,
                  },
                },
              },
            },
          },
        };
      } else {
        // Static token from the configured Vault. Matches the e2e flow.
        await this.kubectlApply(kubeconfigPath, {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name: DEFAULTS.tokenSecret, namespace },
          type: 'Opaque',
          stringData: { token: vaultToken },
        });
        storeSpec = {
          provider: {
            vault: {
              server: vaultUrlCluster,
              path: kvMount,
              version: 'v2',
              auth: {
                tokenSecretRef: { name: DEFAULTS.tokenSecret, key: 'token' },
              },
            },
          },
        };
      }

      // 3. Create the ClusterSecretStore.
      await this.kubectlApply(kubeconfigPath, {
        apiVersion: 'external-secrets.io/v1',
        kind: 'ClusterSecretStore',
        metadata: { name: storeName },
        spec: storeSpec,
      });

      // 4. Give ESO a short window to reconcile, then report.
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const s = await this.getStatus(userId, clusterId, namespace, storeName);
        if (s.storeReady) return s;
      }

      return this.getStatus(userId, clusterId, namespace, storeName);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // -------------------------------------------------------------- helpers
  /**
   * Enable + configure Vault's kubernetes auth method, write a KV-read
   * policy, and bind the ESO ServiceAccount to it. All calls use the
   * platform's configured VAULT_TOKEN / VAULT_URL.
   */
  private async configureVaultKubernetesAuth(opts: {
    kc: KubeConfig;
    namespace: string;
    serviceAccount: string;
    vaultRole: string;
    vaultAuthMount: string;
    vaultKvMount: string;
  }): Promise<void> {
    const current = opts.kc.getCurrentCluster();
    if (!current) throw new BadRequestException('kubeconfig_missing_context');

    const vaultBase = process.env.VAULT_URL;
    if (!vaultBase) throw new BadRequestException('vault_url_not_configured');

    const headers = {
      'X-Vault-Token': vaultToken,
      'Content-Type': 'application/json',
    } as Record<string, string>;

    // Enable (ignore "already enabled" 400s).
    await fetch(`${vaultBase}/sys/auth/${opts.vaultAuthMount}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'kubernetes' }),
    }).catch(() => {});

    const caPem = current.caData
      ? Buffer.from(current.caData, 'base64').toString('utf8')
      : undefined;
    const k8sHost = current.server;

    const cfgRes = await fetch(
      `${vaultBase}/auth/${opts.vaultAuthMount}/config`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kubernetes_host: k8sHost,
          ...(caPem ? { kubernetes_ca_cert: caPem } : {}),
          disable_local_ca_jwt: true,
        }),
      },
    );
    if (!cfgRes.ok) {
      throw new Error(
        `vault_k8s_auth_config_failed:${cfgRes.status}:${await cfgRes.text()}`,
      );
    }

    const policyName = `eso-${opts.namespace}`;
    const policy = [
      `path "${opts.vaultKvMount}/data/*"     { capabilities = ["read"] }`,
      `path "${opts.vaultKvMount}/metadata/*" { capabilities = ["read", "list"] }`,
    ].join('\n');
    const polRes = await fetch(`${vaultBase}/sys/policies/acl/${policyName}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ policy }),
    });
    if (!polRes.ok) {
      throw new Error(
        `vault_policy_write_failed:${polRes.status}:${await polRes.text()}`,
      );
    }

    const roleRes = await fetch(
      `${vaultBase}/auth/${opts.vaultAuthMount}/role/${opts.vaultRole}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bound_service_account_names: [opts.serviceAccount],
          bound_service_account_namespaces: [opts.namespace],
          policies: [policyName],
          ttl: '24h',
        }),
      },
    );
    if (!roleRes.ok) {
      throw new Error(
        `vault_role_write_failed:${roleRes.status}:${await roleRes.text()}`,
      );
    }
  }

  private async kubectlApply(kubeconfigPath: string, manifest: object) {
    const tmp = path.join(
      path.dirname(kubeconfigPath),
      `manifest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
    );
    await fs.writeFile(tmp, JSON.stringify(manifest), { mode: 0o600 });
    try {
      await this.run('kubectl', ['apply', '-f', tmp], {
        KUBECONFIG: kubeconfigPath,
      });
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  /**
   * Run helm/kubectl. Both binaries must be present in the platform image;
   * if not, the spawn error surfaces with a clear message.
   */
  private run(
    cmd: string,
    args: string[],
    extraEnv: NodeJS.ProcessEnv = {},
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        env: { ...process.env, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout?.on('data', (b: Buffer) => {
        const logPiece = b.toString();
        console.info(cmd + ' stdout: ' + logPiece);
        out = (out + logPiece).slice(-4096);
      });
      child.stderr?.on('data', (b: Buffer) => {
        const logPiece = b.toString();
        console.info(cmd + ' stdout: ' + logPiece);
        err = (err + logPiece).slice(-4096);
      });
      child.on('error', (e) =>
        reject(new Error(`${cmd} failed to start: ${e.message}`)),
      );
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              `${cmd} ${args.join(' ')} exited ${code}\n` +
                `stdout: ${out.trim()}\nstderr: ${err.trim()}`,
            ),
          );
        }
      });
    });
  }
}
