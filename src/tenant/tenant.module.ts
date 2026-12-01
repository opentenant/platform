import { Module } from '@nestjs/common';
import { TenantController } from './tenant.controller';
import { TenantService } from './tenant.service';
import { LoginController } from './login.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Users } from '../model/user.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Users])],
  controllers: [TenantController, LoginController],
  providers: [TenantService],
  exports: [TenantService],
})
export class TenantModule {}
