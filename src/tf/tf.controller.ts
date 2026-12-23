import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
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
import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import { supabaseEnv } from '../config';
import { TFService } from './tf.service';
import { LogsResponse, TfRunDTO } from './types';
import { TF } from '../model/tf.entity';
import type { ExtendedRequest } from '../types';

@Controller('k8s')
@UseGuards(withSupabase({ auth: 'user', env: supabaseEnv }))
@ApiBearerAuth('user')
export class TFController {
  constructor(private readonly service: TFService) {}

  @Post('terraform/runs')
  @ApiResponse({ type: TF })
  createRun(
    @Body() body: TfRunDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF | null> {
    return this.service.createRun(user!.id, body);
  }

  @Put('terraform/runs')
  @ApiResponse({ type: TF })
  startRun(
    @Body() body: { id: string },
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF | null> {
    return this.service.startRun(user!.id, body.id);
  }

  @Get('terraform/runs')
  @ApiResponse({ type: [TF] })
  listRuns(
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF[]> {
    return this.service.listRuns(user!.id);
  }

  @Get('terraform/runs/:runId')
  @ApiParam({ name: 'runId' })
  @ApiResponse({ type: TF })
  getRun(
    @Param('runId') runId: string,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): Promise<TF | null> {
    return this.service.getRun(user!.id, runId);
  }

  @Get('terraform/logs/:id')
  @ApiResponse({ type: LogsResponse })
  @ApiParam({
    name: 'id',
    description: 'The ID of the render',
    required: true,
    type: String,
  })
  @ApiQuery({
    name: 'from',
    description: 'The date from which to start filtering the logs',
    required: true,
    type: String,
  })
  @ApiQuery({
    name: 'direction',
    description: 'Order by direction',
    required: true,
    enum: ['ASC', 'DESC'],
  })
  async renderLogs(
    @Param() params: { id: string },
    @Query() query: { from: string; direction: 'ASC' | 'DESC' },
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    return await this.service.getRenderLogs(
      params.id,
      user!.id,
      query.from,
      query.direction,
    );
  }
}
