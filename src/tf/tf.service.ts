import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TF } from '../model/tf.entity';
import { TfRunDTO, TfRunResult, TfRunStatus } from './types';

import { K8sService } from '../k8s/k8s.service';
import { LogPiece } from '../model/logpiece.entity';
import { InjectQueue, PgmqQueue } from 'nestjs-pgmq';
import { config } from '../config';

@Injectable()
export class TFService {
  private readonly activeRuns = new Map<string, true>();
  constructor(
    @InjectRepository(TF)
    private tfRepo: Repository<TF>,
    @InjectRepository(LogPiece)
    private logRepo: Repository<LogPiece>,
    private readonly k8s: K8sService,
    @InjectQueue(config.queue.name)
    private readonly queue: PgmqQueue,
  ) {}

  async createRun(userId: string, dto: TfRunDTO): Promise<TF | null> {
    const cluster = await this.k8s.readCluster(userId, dto.clusterId);
    if (!cluster.valid) throw new BadRequestException('cluster_invalid');

    const key = `${userId}/${dto.clusterId}`;

    if (this.activeRuns.has(key)) {
      throw new ConflictException('run_already_in_progress');
    }

    const run: TfRunDTO = {
      ...dto,
      clusterId: dto.clusterId,
      status: 'created',
      startedAt: Date.now(),
      output: '',
    };

    const newrun = await this.insertRun(userId, run);
    return newrun;
  }

  async startRun(
    userId: string,
    tfId: string,
    opts?: { taskId?: string },
  ): Promise<TF | null> {
    try {
      await this.queue.add(
        'tf',
        {
          tfId,
          userId,
          taskId: opts?.taskId,
        },
        { headers: { retryCount: 1 } },
      );
      await this.updateRunStatus(tfId, 'queue');

      return await this.getRun(userId, tfId);
    } catch {
      throw new NotFoundException('run_not_found');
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

  async insertRun(userId: string, run: TfRunDTO): Promise<TF | null> {
    const n = await this.tfRepo.insert({
      title: 'Run ' + run.clusterId,
      status: run.status,
      data: run,
      cluster: run.clusterId,
      public: run.public ? true : false,
      user_id: userId,
      progress: 0,
      date: new Date().toISOString(),
      result: {},
    });
    return await this.getRun(userId, n.identifiers[0].id);
  }

  async writeRunResult(
    userId: string,
    runId: string,
    result: TfRunResult,
  ): Promise<TF | null> {
    const n = await this.tfRepo.update(
      { id: runId },
      {
        result,
      },
    );
    return await this.getRun(userId, runId);
  }

  async updateRunStatus(runId: string, status: TfRunStatus) {
    await this.tfRepo.update({ id: runId }, { status });
    return await this.tfRepo.findOneBy({ id: runId });
  }

  async updateRunProgress(runId: string, progress: number) {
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
