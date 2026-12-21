import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';

import {
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
  ApiResponse,
} from '@nestjs/swagger';

import { K8sService } from './k8s.service';

import {
  ClusterDTO,
  EsoStatusDTO,
  InstallEsoDTO,
  RegisterClusterDTO,
} from './types';

import { EsoService } from './eso.service';

import { AuthGuard } from '../auth/auth.guard';

import type { ExtendedRequest } from '../types';

@Controller('k8s')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class K8sController {
  fullPermissions = ['k8s:*', 'admin'];
  writePermissions = [...this.fullPermissions, 'k8s:w'];
  readPermissions = [...this.fullPermissions, 'k8s:r'];
  constructor(
    private readonly service: K8sService,
    private readonly eso: EsoService,
  ) {}

  @Post('clusters')
  @ApiResponse({ type: ClusterDTO })
  registerCluster(
    @Body() body: RegisterClusterDTO,
    @Request() { user }: ExtendedRequest,
  ): Promise<ClusterDTO> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.service.registerCluster(user.id, body);
  }

  @Get('clusters')
  @ApiResponse({ type: [ClusterDTO] })
  listClusters(@Request() { user }: ExtendedRequest): Promise<ClusterDTO[]> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.service.listClusters(user.id);
  }

  @Get('shared/clusters')
  @ApiResponse({ type: [ClusterDTO] })
  listSharedClusters(
    @Request() { user }: ExtendedRequest,
  ): Promise<ClusterDTO[]> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.listClusters('shared');
  }

  @Get('shared/clusters/:clusterId')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: ClusterDTO })
  getSharedCluster(
    @Param('clusterId') clusterId: string,
    @Request() { user }: ExtendedRequest,
  ): Promise<ClusterDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.getCluster('shared', clusterId);
  }

  @Get('clusters/:clusterId')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: ClusterDTO })
  getCluster(
    @Param('clusterId') clusterId: string,
    @Request() { user }: ExtendedRequest,
  ): Promise<ClusterDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.service.getCluster(user!.id, clusterId);
  }

  @Delete('clusters/:clusterId')
  @ApiParam({ name: 'clusterId' })
  deleteCluster(
    @Param('clusterId') clusterId: string,
    @Request() { user }: ExtendedRequest,
  ): Promise<{ deleted: boolean }> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.service.deleteCluster(user!.id, clusterId);
  }

  @Get('clusters/:clusterId/eso/status/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiQuery({ name: 'namespace', required: false })
  @ApiQuery({ name: 'storeName', required: false })
  @ApiResponse({ type: EsoStatusDTO })
  getEsoStatus(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: string,
    @Query('namespace') namespace: string | undefined,
    @Query('storeName') storeName: string | undefined,
    @Request() { user }: ExtendedRequest,
  ): Promise<EsoStatusDTO> {
    this.checkPermission(user.data.roles, this.readPermissions);
    return this.eso.getStatus(
      shared === 'shared' ? 'shared' : user!.id,
      clusterId,
      namespace,
      storeName,
    );
  }

  @Post('clusters/:clusterId/eso/install/:shared')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: EsoStatusDTO })
  installEso(
    @Param('clusterId') clusterId: string,
    @Param('shared') shared: string,
    @Body() body: InstallEsoDTO,
    @Request() { user }: ExtendedRequest,
  ): Promise<EsoStatusDTO> {
    this.checkPermission(user.data.roles, this.writePermissions);
    return this.eso.install(
      shared === 'shared' ? 'shared' : user!.id,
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
