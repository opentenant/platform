import { Processor, Process } from 'nestjs-pgmq';
import { config } from '../config';
import type { PgmqJob } from 'nestjs-pgmq';
import { InjectQueue, PgmqQueue } from 'nestjs-pgmq';
import { TfRunDTO, TfRunResult } from './types';
import { TFService } from './tf.service';
import { TerraformRunner } from './terraform';
import { K8sService } from '../k8s/k8s.service';
import { ClusterRecord } from '../k8s/types';
import * as path from 'node:path';

@Processor(config.queue.name)
export class TFProcessor {
  private readonly tf = new TerraformRunner();
  constructor(
    private readonly tfService: TFService,
    @InjectQueue(config.queue.logs)
    private readonly logsQueue: PgmqQueue,
    @InjectQueue(config.queue.task)
    private readonly taskQueue: PgmqQueue,
    private readonly k8s: K8sService,
  ) {}

  @Process('tf')
  async handleTf(
    job: PgmqJob<{
      tfId: string;
      userId: string;
      bucket?: string;
      outputPath?: string;
      runId?: string;
      taskId?: string;
    }>,
  ) {
    const { tfId, userId, taskId } = job.message.data;
    const run = await this.tfService.getRun(tfId, userId);
    if (run?.status !== 'queue') {
      throw new Error('render_is_already_running');
    }
    try {
      await this.tfService.updateRunStatus(tfId, 'running');
      const cluster = await this.k8s.readCluster(userId, run.cluster);

      const result = await this.executeRun(userId, cluster, run.data, tfId);
      run.data.exitCode = result?.exitCode;
      run.status = result?.exitCode === 0 ? 'succeeded' : 'failed';
      await this.tfService.updateRunStatus(tfId, 'succeeded');

      if (taskId) {
        await this.taskQueue.add('task-complete', {
          taskId,
          userId,
          tfId,
          status: 'error',
          error: 'upload_failed',
          date: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.error('render failed', tfId, err);

      this.logsQueue.add('logs', {
        tfId,
        logs: (err as Error)?.message || JSON.stringify(err),
        userId,
        date: new Date().toISOString(),
      });

      await this.tfService.updateRunStatus(tfId, 'failed');

      if (taskId) {
        await this.taskQueue.add('task-complete', {
          taskId,
          userId,
          tfId,
          status: 'error',
          error: (err as Error)?.message ?? String(err),
          date: new Date().toISOString(),
        });
      }
    }
  }

  private async executeRun(
    userId: string,
    cluster: ClusterRecord,
    run: TfRunDTO,
    tfId: string,
  ): Promise<TfRunResult | undefined> {
    try {
      const modulePath = process.env.TF_MODULE_PATH;
      if (!modulePath) throw new Error('TF_MODULE_PATH not set');

      const workDir = path.join(
        process.env.TF_WORK_DIR || path.join(process.cwd(), '.tf-runs'),
        userId,
        run.clusterId,
      );

      const result = await this.tf.run({
        modulePath,
        workDir,
        kubeconfig: cluster.kubeconfig,
        vars: {
          image_tag: run.imageTag ?? '',
        },
        stateKey: cluster.id,
        planOnly: !!run.planOnly,
        timeoutMs: 30 * 60 * 1000,
        onLog: (logs) => {
          run.output = ((run.output ?? '') + logs).slice(-64 * 1024);
          this.logsQueue.add('logs', {
            tfId,
            logs,
            userId,
            date: new Date().toISOString(),
          });
        },
      });
      return result;
    } catch (err) {
      run.status = 'failed';
      run.error = String(err);
    } finally {
      run.finishedAt = Date.now();
      await this.tfService.writeRun(userId, run).catch((err) => {
        console.error('[k8s] final run write failed', err);
        this.logsQueue.add('logs', {
          tfId,
          logs: '[k8s] final run write failed: ' + err?.toString(),
          userId,
          date: new Date().toISOString(),
        });
      });
    }
  }
}
