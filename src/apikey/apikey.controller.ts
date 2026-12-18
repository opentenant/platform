import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';

import {
  ApiBearerAuth,
  ApiParam,
  ApiProperty,
  ApiResponse,
} from '@nestjs/swagger';
import { ApiKeyService } from './apikey.service';
import { Apikey } from '../model/apikey.entity';

import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import { supabaseEnv } from '../config';

export class CreateApiKeyBodyDTO {
  @ApiProperty()
  expiration: number;
  @ApiProperty()
  roles: string[];
}

@Controller('apikey')
@UseGuards(
  withSupabase({
    auth: 'user',
    env: supabaseEnv,
  }),
)
@ApiBearerAuth()
export class ApiKeyController {
  constructor(private readonly apikeyService: ApiKeyService) {}
  @Get('')
  @ApiResponse({ type: [Apikey] })
  async findAll(
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    return (await this.apikeyService.findAll(user!.id)).map((i) => ({
      ...i,
      apikey: undefined,
    }));
  }

  @Delete(':id')
  @ApiParam({
    name: 'id',
    description: 'The ID of the apikey',
    required: true,
    type: String,
  })
  async deleteOne(
    @Param() params: { id: string },
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    return await this.apikeyService.deleteOne(params.id, user!.id);
  }

  @Post()
  @ApiResponse({ type: Apikey })
  async create(
    @Body() body: CreateApiKeyBodyDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    console.info(`create apikey body ${user?.id} `);
    console.info(body);
    return await this.apikeyService.create(
      user!.id,
      body.expiration,
      body.roles,
    );
  }
}
