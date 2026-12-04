import { Module } from '@nestjs/common';
import { DnsController } from './dns.controller';
import { DnsService } from './dns.service';
import { K8sModule } from './k8s.module';
import { TenantModule } from '../tenant/tenant.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [K8sModule, TenantModule, AuthModule],
  controllers: [DnsController],
  providers: [DnsService],
})
export class DnsModule {}
