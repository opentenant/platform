import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Session,
  UseGuards,
} from '@nestjs/common';
import { TenantService } from './tenant.service';
import ClientOAuth2 from 'client-oauth2';
import { config, supabaseEnv } from '../config';
import {
  SupabaseSession,
  SupabaseTenantDTO,
  ConnectRedirectResponseDTO,
  applyMigrationDTO,
  ConnectProjectDTO,
} from '../types';

import { withSupabase, SupabaseCtx } from '@supabase/server/adapters/nestjs';
import type { SupabaseContext } from '@supabase/server';
import {
  ApiBearerAuth,
  ApiParam,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';

const oauth2Client = new ClientOAuth2(config);

@Controller()
@UseGuards(
  withSupabase({
    auth: 'user',
    env: supabaseEnv,
  }),
)
@ApiBearerAuth('user')
export class TenantController {
  constructor(private readonly appService: TenantService) {}

  @Get('platform/me')
  @ApiResponse({ type: SupabaseCtx['userClaims'] })
  async me(@SupabaseCtx('userClaims') user: SupabaseContext['userClaims']) {
    let session: SupabaseSession | undefined;
    try {
      session = await this.appService.getSessionForUser(user!.id);
    } catch (err) {
      console.error('session error', err);
    }

    if (!session?.accessToken) {
      return { error: 'platform_api_not_enabled' };
    }

    return user;
  }

  @Get('platform/projects/:orgId')
  @ApiResponse({
    status: 200,
    description: 'Successfully fetched projects for organization.',
    schema: {
      // 2. Reference the exact schema key name from your external YAML/JSON file
      $ref: getSchemaPath('OrganizationProjectsResponse'),
    },
  })
  @ApiParam({ name: 'orgId' })
  async projects(
    @Param('orgId') orgId,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    const supaManagementClient = await this.appService.createSupaClient(
      user!.id,
    );
    return (await supaManagementClient.getAllProjectsForOrganization(orgId))
      .data;
  }

  @Get('platform/tenant/:clusterId/:id')
  @ApiResponse({ type: SupabaseTenantDTO })
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'id' })
  async getTenant(
    @Param('clusterId') clusterId,
    @Param('id') id,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    const tenant = await this.appService.getTenant(user!.id, id, clusterId);
    if (tenant?.id) {
      const tenantDto: SupabaseTenantDTO = {
        id: tenant.id,
        name: tenant.name,
        status: tenant.status,
        clusterId,
        serviceStatus: tenant.serviceStatus,
        chartSource: tenant.chartSource,
        chartVersion: tenant.chartVersion as string,
        tenantChart: tenant.tenantChart as string,
        bootstrapSQL: tenant.bootstrapSQL as string,
        ref: tenant.ref,
        region: tenant.region,
        created: tenant.created,
        created_at: tenant.created_at,
        user: tenant.user,
        updated: tenant.updated,
      };
      return tenantDto;
    }
    throw NotFoundException;
  }

  @Get('platform/tenants/:clusterId')
  @ApiResponse({ type: SupabaseTenantDTO })
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'id' })
  async listTenants(
    @Param('clusterId') clusterId,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    const tenants = await this.appService.listTenants(user!.id, clusterId);
    return tenants.map((tenant) => ({
      id: tenant.id,
      name: tenant.name,
      status: tenant.status,
      clusterId,
      serviceStatus: tenant.serviceStatus,
      chartSource: tenant.chartSource,
      chartVersion: tenant.chartVersion as string,
      tenantChart: tenant.tenantChart as string,
      bootstrapSQL: tenant.bootstrapSQL as string,
      ref: tenant.ref,
      region: tenant.region,
      created: tenant.created,
      created_at: tenant.created_at,
      user: tenant.user,
      updated: tenant.updated,
    }));
  }

  @Put('platform/tenant/:clusterId/:id/:status')
  @ApiParam({ name: 'id' })
  @ApiParam({ name: 'status' })
  @ApiParam({ name: 'clusterId' })
  async toggleTenant(
    @Param() params: { id: string; status: 'on' | 'off'; clusterId: string },
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    const tenant = await this.appService.getTenant(
      user!.id,
      params.id,
      params.clusterId,
    );
    if (tenant) {
      tenant.serviceStatus = params.status;
      return await this.appService.updateTenant(tenant);
    }
    throw NotFoundException;
  }

  @Post('platform/migration')
  async applyMigration(
    @Body() body: applyMigrationDTO,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    return await this.appService.applyMigration(user!.id, body);
  }

  @Get('platform/organizations')
  @ApiResponse({
    status: 200,
    description: 'Successfully fetched organizations.',
    schema: {
      type: 'array',
      items: {
        $ref: getSchemaPath('OrganizationResponseV1'),
      },
    },
  })
  async organizations(
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ) {
    const supaManagementClient = await this.appService.createSupaClient(
      user!.id,
    );
    return (await supaManagementClient.listAllOrganizations()).data;
  }

  @Get('platform/connect')
  @ApiResponse({ type: ConnectRedirectResponseDTO })
  platformLogin(
    @Session() session: Record<string, any>,
    @SupabaseCtx('userClaims') user: SupabaseContext['userClaims'],
  ): { redirectUri: string } {
    session.user = user?.id;
    const redirectUri = oauth2Client.code.getUri();
    return { redirectUri };
  }

  @Post('platform/connect/:clusterId/:projectId')
  @ApiParam({ name: 'clusterId' })
  @ApiParam({ name: 'projectId' })
  async connectProject(
    @Param('clusterId') clusterId: string,
    @Param('projectId') projectId: string,
    @Body() body: ConnectProjectDTO,
    @SupabaseCtx('userClaims') user,
  ) {
    const existing = await this.appService.getTenant(
      user!.id,
      projectId,
      clusterId,
    );
    if (existing) {
      return {
        status: existing.serviceStatus,
        chartSource: existing.chartSource,
      };
    }
    await this.appService.createTenant(user!.id, clusterId, projectId, body);
    return { status: 'on', chartSource: body.chartSource };
    // return await this.getTenant(clusterId, projectId, user)
  }
}
