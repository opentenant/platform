import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiResponse } from '@nestjs/swagger';
import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import { supabaseEnv } from '../config';
import { K8sService } from './k8s.service';
import {
  ClusterDTO,
  RegisterClusterDTO,
  StartTfRunDTO,
  TfRunDTO,
} from './types';

@Controller('k8s')
@UseGuards(withSupabase({ auth: 'user', env: supabaseEnv }))
@ApiBearerAuth('user')
export class K8sController {
  constructor(private readonly service: K8sService) {}

  // ---- clusters ----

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
}
