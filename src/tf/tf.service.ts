import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { TF } from '../model/tf.entity';
import { TfRunDTO, TfRunResult, TfRunStatus } from './types';

import { K8sService } from '../k8s/k8s.service';
import { LogPiece } from '../model/logpiece.entity';
import { InjectQueue, PgmqQueue } from 'nestjs-pgmq';
import { config } from '../config';

@Injectable()
export class TFService {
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
    const cluster = await this.k8s.readCluster(
      dto.shared ? 'shared' : userId,
      dto.clusterId,
    );
    if (!cluster.valid) throw new BadRequestException('cluster_invalid');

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
    const existing = await this.getRun(userId, tfId);
    if (!existing?.id) throw new NotFoundException('run_not_found');

    if (existing?.status !== 'created') throw new Error('wrong_status');

    const activeRuns = await this.getByStatus({
      userId: existing.data.shared ? 'shared' : existing.user_id,
      cluster: existing.cluster,
    });

    if (activeRuns.length)
      throw new Error('already_have_an_active_task_on_this_cluster');

    const nrun = await this.updateRunStatus(tfId, 'queue');

    await this.queue.add(
      'tf',
      {
        tfId,
        userId,
        taskId: opts?.taskId,
      },
      { headers: { retryCount: 1 } },
    );

    return nrun;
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
      title: run.title ? run.title : 'Run ' + run.clusterId,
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

  async getRenderLogs(
    tfId: string,
    userId: string,
    from: string,
    direction: 'ASC' | 'DESC',
  ) {
    const logs = await this.logRepo.find({
      where: {
        tf: tfId,
        user_id: userId,
        date: MoreThan(new Date(from)),
      },
      order: { date: { direction: direction || 'ASC' } },
    });
    return { logs };
  }

  async getByStatus(query: {
    offset?: string;
    limit?: string;
    search?: string;
    userId?: string;
    cluster?: string;
    status?: TfRunStatus;
  }): Promise<TF[]> {
    const whereQuery = this.tfRepo
      .createQueryBuilder('tf')
      .select([
        'tf.id',
        'tf.title',
        'tf.result',
        'tf.user_id',
        'tf.cluster',
        'tf.data',
      ])
      .where('tf.public = true AND tf.status = :status', {
        status: query.status,
      });

    if (query.userId && query.userId.length > 5) {
      whereQuery.andWhere('tf.user_id = :user', {
        user: query.userId,
      });
    }

    if (query.cluster && query.cluster.length > 5) {
      whereQuery.andWhere('tf.cluster = :cluster', {
        cluster: query.cluster,
      });
    }

    if (query.search && query.search.length > 1) {
      whereQuery.andWhere('tf.title ILIKE :search', {
        search: `%${query.search}%`,
      });
    }

    const offset = query.offset ? parseInt(query.offset, 10) : 0;
    const limit = query.limit ? parseInt(query.limit, 10) : 10;

    return await whereQuery
      .orderBy('tf.date', 'ASC')
      .offset(offset)
      .limit(limit)
      .getMany();
  }
}
