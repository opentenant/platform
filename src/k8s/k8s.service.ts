import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import * as vault from 'vault-client-typescript';
import { randomUUID } from 'node:crypto';
import { KubeConfig, VersionApi } from '@kubernetes/client-node';

import { vaultClientConfig } from '../config';
import { ClusterDTO, ClusterRecord, RegisterClusterDTO } from './types';

const secretsClient = new vault.SecretsApi(vaultClientConfig);

@Injectable()
export class K8sService {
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
      shared: dto.shared,
      valid: validation.ok,
      serverVersion: validation.serverVersion,
      createdAt: now,
      updatedAt: now,
      lastValidatedAt: now,
    };

    const namespace = dto.shared ? 'shared' : userId;

    await secretsClient.kvV2Write(
      `users/${namespace}/k8s-clusters/${record.id}`,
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

  async readCluster(userId: string, clusterId: string): Promise<ClusterRecord> {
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

  loadKubeConfig(raw: string): KubeConfig {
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

    if (cluster.caFile || user.certFile || user.keyFile) {
      throw new BadRequestException('kubeconfig_file_paths_unsupported');
    }

    return kc;
  }

  /** Convenience: load the kubeconfig for one of the caller's registered clusters. */
  async getKubeConfigFor(
    userId: string,
    clusterId: string,
  ): Promise<KubeConfig> {
    const cluster = await this.readCluster(userId, clusterId);
    return this.loadKubeConfig(cluster.kubeconfig);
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
