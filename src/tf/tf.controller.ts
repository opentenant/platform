import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiResponse } from '@nestjs/swagger';
import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import { supabaseEnv } from '../config';
import { TFService } from './tf.service';
import { StartTfRunDTO, TfRunDTO } from './types';
import { TF } from '../model/tf.entity';

@Controller('k8s')
@UseGuards(withSupabase({ auth: 'user', env: supabaseEnv }))
@ApiBearerAuth('user')
export class TFController {
  constructor(private readonly service: TFService) {}

  @Post('terraform/runs')
  @ApiResponse({ type: TfRunDTO })
  createRun(
    @Body() body: StartTfRunDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF | null> {
    return this.service.createRun(user!.id, body);
  }

  @Get('terraform/runs')
  @ApiResponse({ type: [TfRunDTO] })
  listRuns(
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF[]> {
    return this.service.listRuns(user!.id);
  }

  @Get('terraform/runs/:runId')
  @ApiParam({ name: 'runId' })
  @ApiResponse({ type: TfRunDTO })
  getRun(
    @Param('runId') runId: string,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF | null> {
    return this.service.getRun(user!.id, runId);
  }
}
