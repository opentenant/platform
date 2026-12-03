import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
  ApiResponse,
} from '@nestjs/swagger';
import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import { supabaseEnv } from '../config';
import { K8sService } from './k8s.service';
import {
  ClusterDTO,
  EsoStatusDTO,
  InstallEsoDTO,
  RegisterClusterDTO,
} from './types';
import { EsoService } from './eso.service';

@Controller('k8s')
@UseGuards(withSupabase({ auth: 'user', env: supabaseEnv }))
@ApiBearerAuth('user')
export class K8sController {
  constructor(
    private readonly service: K8sService,
    private readonly eso: EsoService,
  ) {}

  @Post('clusters')
  @ApiResponse({ type: ClusterDTO })
  registerCluster(
    @Body() body: RegisterClusterDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<ClusterDTO> {
    return this.service.registerCluster(user!.id, body);
  }

  @Get('clusters')
  @ApiResponse({ type: [ClusterDTO] })
  listClusters(
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<ClusterDTO[]> {
    return this.service.listClusters(user!.id);
  }

  @Get('clusters/:clusterId')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: ClusterDTO })
  getCluster(
    @Param('clusterId') clusterId: string,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<ClusterDTO> {
    return this.service.getCluster(user!.id, clusterId);
  }

  @Delete('clusters/:clusterId')
  @ApiParam({ name: 'clusterId' })
  deleteCluster(
    @Param('clusterId') clusterId: string,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<{ deleted: boolean }> {
    return this.service.deleteCluster(user!.id, clusterId);
  }
  
  @Get('clusters/:clusterId/eso/status')
  @ApiParam({ name: 'clusterId' })
  @ApiQuery({ name: 'namespace', required: false })
  @ApiQuery({ name: 'storeName', required: false })
  @ApiResponse({ type: EsoStatusDTO })
  getEsoStatus(
    @Param('clusterId') clusterId: string,
    @Query('namespace') namespace: string | undefined,
    @Query('storeName') storeName: string | undefined,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<EsoStatusDTO> {
    return this.eso.getStatus(user!.id, clusterId, namespace, storeName);
  }

  @Post('clusters/:clusterId/eso/install')
  @ApiParam({ name: 'clusterId' })
  @ApiResponse({ type: EsoStatusDTO })
  installEso(
    @Param('clusterId') clusterId: string,
    @Body() body: InstallEsoDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<EsoStatusDTO> {
    return this.eso.install(user!.id, clusterId, body);
  }
}
