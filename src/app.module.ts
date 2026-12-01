import { Module } from '@nestjs/common';
import { SupabaseController } from './supabase/supabase.controller';
import { SupabaseService } from './supabase/supabase.service';
import { LoginController } from './supabase/login.controller';
import { GitlabLoginController } from './git/gitlab.controller';
import { GithubLoginController } from './git/github.controller';
import { PipelineController } from './pipelines/pipeline.controller';
import { PipelineService } from './pipelines/pipeline.service';
import { WebhookController } from './git/webhook.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { config } from './config';
import { GithubService } from './git/github.service';
import { Users } from './model/user.entity';
import { ValidatorController } from './pipelines/validator.controller';
import { K8sModule } from './k8s/k8s.module';
import { TFModule } from './tf/tf.module';
import { PgmqModule } from 'nestjs-pgmq';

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
    // 2. Register a queue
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
    K8sModule,
    TFModule,
  ],
  controllers: [
    SupabaseController,
    LoginController,
    GitlabLoginController,
    GithubLoginController,
    PipelineController,
    WebhookController,
    ValidatorController,
  ],
  providers: [SupabaseService, PipelineService, GithubService],
})
export class AppModule {}
