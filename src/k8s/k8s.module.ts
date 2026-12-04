import { Module } from '@nestjs/common';
import { K8sController } from './k8s.controller';
import { K8sService } from './k8s.service';
import { EsoService } from './eso.service';
import { AuthService } from '../auth/auth.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Apikey } from '../model/apikey.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Apikey])],
  controllers: [K8sController],
  providers: [K8sService, EsoService, AuthService],
  exports: [K8sService],
})
export class K8sModule {}
