import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import * as vault from 'vault-client-typescript';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { KubeConfig, VersionApi } from '@kubernetes/client-node';

import { vaultClientConfig } from '../config';
import {
  ClusterDTO,
  ClusterRecord,
  RegisterClusterDTO,
  StartTfRunDTO,
  TfRunDTO,
} from './types';
import { TerraformRunner } from './terraform';

const secretsClient = new vault.SecretsApi(vaultClientConfig);

@Injectable()
export class K8sService {
  private readonly activeRuns = new Map<string, true>();
  private readonly tf = new TerraformRunner();

  // -------------------------------------------------------------------------
  // Clusters
  // -------------------------------------------------------------------------

  async registerCluster(
    userId: string,
    dto: RegisterClusterDTO,
  ): Promise<ClusterDTO> {
    const kc = this.loadKubeConfig(dto.kubeconfig);
    const currentCluster = kc.getCurrentCluster()!;
    const endpoint = dto.endpoint || currentCluster.server;

    const validation = await this.ping(kc);
    console.info('[k8s] cluster registration', {
      endpoint,
      ok: validation.ok,
      serverVersion: validation.serverVersion,
    });

    const now = Date.now();
    const record: ClusterRecord = {
      id: randomUUID(),
      name: dto.name,
      endpoint,
      kubeconfig: dto.kubeconfig,
      valid: validation.ok,
      serverVersion: validation.serverVersion,
      createdAt: now,
      updatedAt: now,
      lastValidatedAt: now,
    };

    await secretsClient.kvV2Write(
      `users/${userId}/k8s-clusters/${record.id}`,
      'secret',
      { data: record },
    );

    return this.toClusterDto(record);
  }

  async listClusters(userId: string): Promise<ClusterDTO[]> {
    const ids = await this.listKeys(`users/${userId}/k8s-clusters`);
    const records = await Promise.all(
      ids.map(async (id) => {
        try {
          const rec = (
            await secretsClient.kvV2Read(
              `users/${userId}/k8s-clusters/${id}`,
              'secret',
            )
          ).data as ClusterRecord;
          return this.toClusterDto(rec);
        } catch {
          return undefined;
        }
      }),
    );
    return records.filter(Boolean) as ClusterDTO[];
  }

  async getCluster(userId: string, clusterId: string): Promise<ClusterDTO> {
    return this.toClusterDto(await this.readCluster(userId, clusterId));
  }

  async deleteCluster(
    userId: string,
    clusterId: string,
  ): Promise<{ deleted: boolean }> {
    await this.readCluster(userId, clusterId); // 404 if missing
    await secretsClient.kvV2Delete(
      `users/${userId}/k8s-clusters/${clusterId}`,
      'secret',
    );
    return { deleted: true };
  }

  private async readCluster(
    userId: string,
    clusterId: string,
  ): Promise<ClusterRecord> {
    try {
      return (
        await secretsClient.kvV2Read(
          `users/${userId}/k8s-clusters/${clusterId}`,
          'secret',
        )
      ).data as ClusterRecord;
    } catch {
      throw new NotFoundException('cluster_not_found');
    }
  }

  private toClusterDto(rec: ClusterRecord): ClusterDTO {
    const { kubeconfig: _omit, ...rest } = rec;
    return rest;
  }

  async startRun(userId: string, dto: StartTfRunDTO): Promise<TfRunDTO> {
    const cluster = await this.readCluster(userId, dto.clusterId);
    if (!cluster.valid) throw new BadRequestException('cluster_invalid');

    const key = `${userId}/${dto.clusterId}`;
    if (this.activeRuns.has(key)) {
      throw new ConflictException('run_already_in_progress');
    }
    this.activeRuns.set(key, true);

    const run: TfRunDTO = {
      id: randomUUID(),
      clusterId: dto.clusterId,
      status: 'running',
      startedAt: Date.now(),
      output: '',
    };
    await this.writeRun(userId, run);

    void this.executeRun(userId, cluster, run, dto)
      .catch((err) => console.error('[k8s] executeRun failed', err))
      .finally(() => {
        this.activeRuns.delete(key);
      });

    return run;
  }

  async getRun(userId: string, runId: string): Promise<TfRunDTO> {
    try {
      return (
        await secretsClient.kvV2Read(
          `users/${userId}/k8s-tf-runs/${runId}`,
          'secret',
        )
      ).data as TfRunDTO;
    } catch {
      throw new NotFoundException('run_not_found');
    }
  }

  async listRuns(userId: string, clusterId?: string): Promise<TfRunDTO[]> {
    const ids = await this.listKeys(`users/${userId}/k8s-tf-runs`);
    const all = await Promise.all(
      ids.map((id) => this.getRun(userId, id).catch(() => undefined)),
    );
    return (all.filter(Boolean) as TfRunDTO[]).filter(
      (r) => !clusterId || r.clusterId === clusterId,
    );
  }

  private async executeRun(
    userId: string,
    cluster: ClusterRecord,
    run: TfRunDTO,
    dto: StartTfRunDTO,
  ): Promise<void> {
    try {
      const modulePath = process.env.TF_MODULE_PATH;
      if (!modulePath) throw new Error('TF_MODULE_PATH not set');

      const workDir = path.join(
        process.env.TF_WORK_DIR || path.join(process.cwd(), '.tf-runs'),
        userId,
        dto.clusterId,
      );

      // Debounced flush so GET /runs/:id shows near-real-time progress.
      let lastFlush = 0;
      const flush = () => {
        const now = Date.now();
        if (now - lastFlush < 2000) return;
        lastFlush = now;
        void this.writeRun(userId, run).catch(() => undefined);
      };

      const result = await this.tf.run({
        modulePath,
        workDir,
        kubeconfig: cluster.kubeconfig,
        vars: {
          vault_address: process.env.VAULT_ADDR as string,
          vault_token: process.env.VAULT_TOKEN  as string,
          tenant_mount: process.env.TENANT_MOUNT ?? 'secret',
          tenant_prefix: process.env.TENANT_PREFIX ?? 'tenants',
          namespace_prefix: process.env.NAMESPACE_PREFIX ?? 'opentenant-',
          cluster_secret_store_name:
            process.env.CLUSTER_SECRET_STORE_NAME ?? 'vault-backend',
          image_tag: dto.imageTag ?? '',
        },
        planOnly: !!dto.planOnly,
        timeoutMs: 30 * 60 * 1000,
        onLog: (chunk) => {
          run.output = ((run.output ?? '') + chunk).slice(-64 * 1024);
          console.log(chunk)
          flush();
        },
      });

      run.exitCode = result.exitCode;
      run.status = result.exitCode === 0 ? 'succeeded' : 'failed';
    } catch (err) {
      run.status = 'failed';
      run.error = String(err);
    } finally {
      run.finishedAt = Date.now();
      await this.writeRun(userId, run).catch((err) =>
        console.error('[k8s] final run write failed', err),
      );
    }
  }

  private async writeRun(userId: string, run: TfRunDTO): Promise<void> {
    await secretsClient.kvV2Write(
      `users/${userId}/k8s-tf-runs/${run.id}`,
      'secret',
      { data: run },
    );
  }

  private async listKeys(prefix: string): Promise<string[]> {
    try {
      const r = await secretsClient.kvV2List(
        prefix,
        'secret',
        vault.SecretsApiKvV2ListListEnum.TRUE,
      );
      return (r.keys ?? []).map((k) => k.replace(/\/$/, ''));
    } catch {
      return [];
    }
  }

  private loadKubeConfig(raw: string): KubeConfig {
    const kc = new KubeConfig();
    try {
      kc.loadFromString(raw);
    } catch (err) {
      console.error('[k8s] kubeconfig parse failed', err);
      throw new BadRequestException('invalid_kubeconfig');
    }

    const cluster = kc.getCurrentCluster();
    const user = kc.getCurrentUser();
    if (!cluster) throw new BadRequestException('kubeconfig_missing_context');
    if (!user) throw new BadRequestException('kubeconfig_user_not_found');

    if (process.env.K8S_ALLOW_EXEC_PLUGINS !== 'true') {
      if (user.exec || user.authProvider) {
        throw new BadRequestException('kubeconfig_exec_plugins_unsupported');
      }
    }

    if (
      cluster.caFile ||
      user.certFile ||
      user.keyFile
    ) {
      throw new BadRequestException('kubeconfig_file_paths_unsupported');
    }

    return kc;
  }

  private async ping(
    kc: KubeConfig,
  ): Promise<{ ok: boolean; serverVersion?: string }> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const api = kc.makeApiClient(VersionApi);
      const res = await Promise.race([
        api.getCode(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), 10_000);
        }),
      ]);
      return { ok: true, serverVersion: res?.gitVersion };
    } catch (err) {
      console.error(
        '[k8s] ping failed',
        err instanceof Error ? err.message : String(err),
      );
      return { ok: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}