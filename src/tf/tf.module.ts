import { Module } from '@nestjs/common';
import { TFController } from './tf.controller';
import { TFService } from './tf.service';
import { K8sService } from '../k8s/k8s.service';
import { TF } from '../model/tf.entity';

@Module({
  controllers: [TFController],
  providers: [TFService, K8sService, TF],
  exports: [TFService],
})
export class TFModule {}
