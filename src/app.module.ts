import { Module } from '@nestjs/common';
import { PgmqModule } from 'nestjs-pgmq';
import { GitlabLoginController } from './git/gitlab.controller';
import { GithubLoginController } from './git/github.controller';
import { PipelineController } from './repo/repo.controller';
import { PipelineService } from './repo/repo.service';
import { WebhookController } from './git/webhook.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { config } from './config';
import { GithubService } from './git/github.service';
import { Users } from './model/user.entity';
import { ValidatorController } from './repo/validator.controller';
import { K8sModule } from './k8s/k8s.module';
import { TFModule } from './tf/tf.module';
import { TenantModule } from './tenant/tenant.module';
import { ApiKeyModule } from './apikey/apikey.module';
import { ConfModule } from './conf/conf.module';
import { DnsModule } from './k8s/dns.module';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      ...config.db,
    }),
    PgmqModule.forRootAsync({
      useFactory: () => ({
        connection: config.db,
      }),
    }),
    PgmqModule.registerQueue({
      name: config.queue.name,
    }),
    PgmqModule.registerQueue({
      name: config.queue.logs,
    }),
    PgmqModule.registerQueue({
      name: config.queue.task,
    }),
    TypeOrmModule.forFeature([Users]),
    ConfModule,
    DnsModule,
    ApiKeyModule,
    K8sModule,
    TFModule,
    TenantModule,
  ],
  controllers: [
    GitlabLoginController,
    GithubLoginController,
    PipelineController,
    WebhookController,
    ValidatorController,
  ],
  providers: [PipelineService, GithubService],
})
export class AppModule {}
