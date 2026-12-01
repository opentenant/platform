import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import * as vault from 'vault-client-typescript';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import { vaultClientConfig } from '../config';
import { ClusterRecord } from '../k8s/types';
import { TerraformRunner } from './terraform';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TF } from '../model/tf.entity';
import { StartTfRunDTO, TfRunDTO } from './types';

import { K8sService } from '../k8s/k8s.service';

const secretsClient = new vault.SecretsApi(vaultClientConfig);

@Injectable()
export class TFService {
  private readonly activeRuns = new Map<string, true>();
  private readonly tf = new TerraformRunner();
  constructor(
    @InjectRepository(TF)
    private tfRepo: Repository<TF>,
    private readonly k8s: K8sService,
  ) {}

  async startRun(userId: string, dto: StartTfRunDTO): Promise<TfRunDTO> {
    const cluster = await this.k8s.readCluster(userId, dto.clusterId);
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
          image_tag: dto.imageTag ?? '',
        },
        stateKey: cluster.id,
        planOnly: !!dto.planOnly,
        timeoutMs: 30 * 60 * 1000,
        onLog: (chunk) => {
          run.output = ((run.output ?? '') + chunk).slice(-64 * 1024);
          console.log(chunk);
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
}
