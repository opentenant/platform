import { Processor, Process } from 'nestjs-pgmq';
import { config } from '../config';
import type { PgmqJob } from 'nestjs-pgmq';
import { TFService } from './tf.service';

@Processor(config.queue.logs)
export class LogsProcessor {
  constructor(private readonly tfService: TFService) {}

  @Process('logs')
  async handleLogs(
    job: PgmqJob<{
      tfId: string;
      logs: string;
      userId: string;
      date: string;
    }>,
  ) {
    try {
      const { tfId, logs, userId, date } = job.message.data;
      if (tfId && logs?.length) {
        console.info(`[tfId/userId ${tfId}/${userId}] ${logs}`);
        await this.tfService.appendLogs(tfId, logs, userId, date);
        return;
      }
    } catch (err) {
      console.error('logs err', err);
    }
  }
}
