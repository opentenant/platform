import { Module } from '@nestjs/common';
import { TFController } from './tf.controller';
import { TFService } from './tf.service';
import { K8sService } from '../k8s/k8s.service';
import { TF } from '../model/tf.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LogPiece } from '../model/logpiece.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([TF]),
    TypeOrmModule.forFeature([LogPiece]),
  ],
  controllers: [TFController],
  providers: [TFService, K8sService],
  exports: [TFService],
})
export class TFModule {}
