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

    console.info('starting a new tf run', job.message.data);

    try {
      const run = await this.tfService.getRun(userId, tfId);

      console.info(`run ${run?.id} status ${run?.status}`);

      if (!run?.id) throw new Error('run_not_found');

      if (run?.status !== 'queue') return 'tf_is_already_running';

      await this.tfService.updateRunStatus(tfId, 'running');

      const cluster = await this.k8s.readCluster(
        run?.data.shared ? 'shared' : userId,
        run.cluster,
      );

      console.info('before exec run on cluster', cluster.id);

      const result = await this.executeRun(userId, cluster, run.data, tfId);

      if (!result) {
        throw new Error('no_result');
      }

      run.data.exitCode = result?.exitCode;

      run.status = result?.exitCode === 0 ? 'succeeded' : 'failed';

      await this.tfService.updateRunStatus(tfId, run.status);

      await this.tfService.writeRunResult(userId, tfId, result);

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
      console.error('task failed', tfId, err);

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
        user_id: userId,
        cluster_id: cluster.id,
      },
      stateKey: `${userId}/${cluster.id}`,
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
  }
}
