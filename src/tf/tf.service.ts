import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ClusterRecord } from '../k8s/types';
import { TerraformRunner } from './terraform';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TF } from '../model/tf.entity';
import { StartTfRunDTO, TfRunDTO, TfRunStatus } from './types';

import { K8sService } from '../k8s/k8s.service';
import { LogPiece } from '../model/logpiece.entity';

@Injectable()
export class TFService {
  private readonly activeRuns = new Map<string, true>();
  private readonly tf = new TerraformRunner();
  constructor(
    @InjectRepository(TF)
    private tfRepo: Repository<TF>,
    private logRepo: Repository<LogPiece>,
    private readonly k8s: K8sService,
  ) {}

  async startRun(userId: string, dto: StartTfRunDTO): Promise<TF | null> {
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

    const newrun = await this.writeRun(userId, run);
    this.executeRun(userId, cluster, run, dto)
      .catch((err) => console.error('[k8s] executeRun failed', err))
      .finally(() => {
        this.activeRuns.delete(key);
      });
    return newrun;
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

  async getRun(userId: string, runId: string): Promise<TF | null> {
    try {
      return await this.tfRepo.findOneBy({ user_id: userId, id: runId });
    } catch {
      throw new NotFoundException('run_not_found');
    }
  }

  async listRuns(userId: string, clusterId?: string): Promise<TF[]> {
    return await this.tfRepo.findBy({ user_id: userId, cluster: clusterId });
  }

  private async writeRun(userId: string, run: TfRunDTO): Promise<TF | null> {
    const n = await this.tfRepo.insert({
      title: 'Run ' + run.clusterId,
      status: 'created',
      data: run,
      public: run.public ? true : false,
      user_id: userId,
      progress: 0,
      date: new Date().toISOString(),
      result: {},
    });
    return await this.getRun(userId, n.identifiers[0].id);
  }

  async updateRenderStatus(runId: string, status: TfRunStatus) {
    await this.tfRepo.update({ id: runId }, { status });
    return await this.tfRepo.findOneBy({ id: runId });
  }

  async updateRenderProgress(runId: string, progress: number) {
    await this.tfRepo.update({ id: runId }, { progress });
  }

  async appendLogs(runId: string, logs: string, userId: string, date: string) {
    return await this.logRepo.insert({
      logs,
      tf: runId,
      user_id: userId,
      date,
    });
  }
}
