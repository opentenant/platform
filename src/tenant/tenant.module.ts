import { Module } from '@nestjs/common';
import { TenantController } from './tenant.controller';
import { TenantService } from './tenant.service';
import { LoginController } from './login.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Users } from '../model/user.entity';
import { ConfService } from '../conf/conf.service';

@Module({
  imports: [TypeOrmModule.forFeature([Users])],
  controllers: [TenantController, LoginController],
  providers: [TenantService, ConfService],
  exports: [TenantService],
})
export class TenantModule {}
