import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiResponse } from '@nestjs/swagger';

import { DnsService } from './dns.service';
import { AuthGuard } from '../auth/auth.guard';
import type { ExtendedRequest } from '../types';
import {
  BindTenantResultDTO,
  DeleteBindingResultDTO,
  DnsStatusDTO,
  IngressStatusDTO,
  InstallCoreDnsDTO,
  InstallIngressDTO,
  SetTenantBindingDTO,
  TenantBindingDTO,
} from './types';

@Controller('k8s')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class DnsController {
  fullPermissions = ['k8s:*', 'admin'];
  writePermissions = [...this.fullPermissions, 'k8s:w', 'dns:*', 'dns:w'];
  readPermissions = [...this.fullPermissions, 'k8s:r', 'dns:*', 'dns:r'];

  constructor(private readonly service: DnsService) {}

  @Get('clusters/:clusterId/dns/status/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: DnsStatusDTO })
  getDnsStatus(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Request() { user }: ExtendedRequest,
  ): Promise<DnsStatusDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.getCoreDnsStatus(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
    );
  }

  @Get('clusters/:clusterId/ingress/status/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: IngressStatusDTO })
  getIngressStatus(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Request() { user }: ExtendedRequest,
  ): Promise<IngressStatusDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.getIngressStatus(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
    );
  }

  @Get('clusters/:clusterId/dns/tenants/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: [TenantBindingDTO] })
  listBindings(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Request() { user }: ExtendedRequest,
  ): Promise<TenantBindingDTO[]> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.listBindings(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
    );
  }

  @Get('clusters/:clusterId/dns/tenants/:projectId/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'projectId' })
  @ApiResponse({ type: TenantBindingDTO })
  getBinding(
    @Param('clusterId') clusterId: string,
    @Param('projectId') projectId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Request() { user }: ExtendedRequest,
  ): Promise<TenantBindingDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.getBinding(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
      projectId,
    );
  }

  @Put('clusters/:clusterId/dns/tenants/:projectId/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'projectId' })
  @ApiResponse({ type: BindTenantResultDTO })
  setBinding(
    @Param('clusterId') clusterId: string,
    @Param('projectId') projectId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Body() body: SetTenantBindingDTO,
    @Request() { user }: ExtendedRequest,
  ): Promise<BindTenantResultDTO> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.service.setBinding(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
      projectId,
      body,
    );
  }

  @Delete('clusters/:clusterId/dns/tenants/:projectId/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'projectId' })
  @ApiResponse({ type: DeleteBindingResultDTO })
  deleteBinding(
    @Param('clusterId') clusterId: string,
    @Param('projectId') projectId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Request() { user }: ExtendedRequest,
  ): Promise<DeleteBindingResultDTO> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.service.deleteBinding(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
      projectId,
    );
  }
  @Post('clusters/:clusterId/dns/install/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: DnsStatusDTO })
  installCoreDns(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Body() body: InstallCoreDnsDTO,
    @Request() { user }: ExtendedRequest,
  ): Promise<DnsStatusDTO> {
    this.checkPermission(user.data.roles, this.fullPermissions);
    return this.service.installCoreDns(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
      body,
    );
  }

  @Post('clusters/:clusterId/ingress/install/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: IngressStatusDTO })
  installIngress(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: 'public' | 'shared',
    @Body() body: InstallIngressDTO,
    @Request() { user }: ExtendedRequest,
  ): Promise<IngressStatusDTO> {
    console.info('instal ingress for cluster', { clusterId, body, user });
    this.checkPermission(user.data.roles, this.fullPermissions);
    return this.service.installIngress(
      shared === 'shared' ? 'shared' : user.id,
      clusterId,
      body,
    );
  }

  private checkPermission(roles: string[], permissions: string[]) {
    const hasPermission = roles.some((role) => permissions.includes(role));
    if (!hasPermission) throw new MethodNotAllowedException();
    return hasPermission;
  }
}
