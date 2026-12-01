import { Module } from '@nestjs/common';
import { TFController } from './tf.controller';
import { TFService } from './tf.service';
import { K8sService } from '../k8s/k8s.service';
import { TF } from '../model/tf.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LogPiece } from '../model/logpiece.entity';
import { config } from '../config';
import { TFProcessor } from './tf.processor';
import { LogsProcessor } from './logs.processor';
const optionalProviders = [
  ...(config.queue.isLogsRunner ? [LogsProcessor] : []),
  ...(config.queue.isRenderRunner ? [TFProcessor] : []),
];

@Module({
  imports: [
    TypeOrmModule.forFeature([TF]),
    TypeOrmModule.forFeature([LogPiece]),
  ],
  controllers: [TFController],
  providers: [TFService, K8sService, ...optionalProviders],
  exports: [TFService],
})
export class TFModule {}
