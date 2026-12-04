import { Injectable } from '@nestjs/common';

import {
  config,
  vaultClientConfig,
  PLATFORM_HOST,
  TENANT_WORKER_LOGIN,
} from '../config';
import ClientOAuth2 from 'client-oauth2';
import * as vault from 'vault-client-typescript';
import {
  applyMigrationDTO,
  ChartOpts,
  HelmTenant,
  SupabaseSession,
  SupabaseTenant,
} from '../types';
import { SupabaseManagementAPI } from 'supabase-management-js';
import {
  createPostgresCredentials,
  createTenantRoleQuery,
  generateSecurePassword,
  renderBootstrap,
} from '../utils';
import { getProject } from './supabase';
import { InjectRepository } from '@nestjs/typeorm';
import { Users } from '../model/user.entity';
import { Repository } from 'typeorm';
import { SupabaseContext } from '@supabase/server';
import { ConfService } from '../conf/conf.service';

const secretsClient = new vault.SecretsApi(vaultClientConfig);
const oauth2Client = new ClientOAuth2(config);
@Injectable()
export class TenantService {
  constructor(
    @InjectRepository(Users)
    private userRepo: Repository<Users>,
    private conf: ConfService,
  ) {}
  async getSessionForUser(userId: string) {
    let session = (
      await secretsClient.kvV2Read(`users/${userId}/session`, 'secret')
    ).data as SupabaseSession;
    const sessionExpiresDate = session.created + session.expires;
    const isSessionValid = new Date().valueOf() < sessionExpiresDate;
    if (!isSessionValid) {
      const oauthSession = await oauth2Client
        .createToken(session.accessToken as string, session.refreshToken as any)
        .refresh();
      if (!oauthSession.accessToken)
        throw new Error('unable_to_refresh_session');
      session = await this.saveOauthSession(userId, oauthSession);
    }
    return session;
  }

  async saveOauthSession(
    userId: string,
    oauthSession: ClientOAuth2.Token,
  ): Promise<SupabaseSession> {
    const session: SupabaseSession = {
      accessToken: oauthSession.accessToken,
      refreshToken: oauthSession.refreshToken,
      created: new Date().valueOf(),
      expires: !isNaN(parseInt(process.env.TOKEN_EXPIRE_TIME as string))
        ? parseInt(process.env.TOKEN_EXPIRE_TIME as string)
        : 3600,
      refresh_token: oauthSession.refreshToken,
      access_token: oauthSession.accessToken,
    };

    await secretsClient.kvV2Write(`users/${userId}/session`, 'secret', {
      data: session,
    });
    return session;
  }

  async createSupaClient(userId: string): Promise<SupabaseManagementAPI> {
    const session = await this.getSessionForUser(userId);
    const accessToken = session.accessToken ?? session.access_token;
    const supaManagementClient = new SupabaseManagementAPI({
      accessToken,
    });
    return supaManagementClient;
  }

  async getTenant(userId: string, projectId: string, clusterId: string) {
    try {
      return (
        await secretsClient.kvV2Read(
          `tenants/${userId}/${clusterId}/${projectId}`,
          'secret',
        )
      ).data as SupabaseTenant;
    } catch (error) {
      // console.error('tenant not found', error);
      // 404 is the normal "not provisioned yet" signal, not an error.
    }
  }

  async updateTenant(tenant: SupabaseTenant) {
    await secretsClient.kvV2Write(
      `tenants/${tenant.user}/${tenant.clusterId}/${tenant.id}`,
      'secret',
      {
        data: tenant,
      },
    );
    return this.getTenant(tenant.user, tenant.id, tenant.clusterId);
  }

  async applyMigration(userId: string, body: applyMigrationDTO) {
    const { projectId, sql, name } = body;
    const supaManagementClient = await this.createSupaClient(userId);
    return await supaManagementClient.applyAMigration(projectId, {
      query: sql,
      name,
    });
  }

  async createTenant(
    userId: string,
    clusterId: string,
    projectId: string,
    opts: ChartOpts,
  ): Promise<SupabaseTenant | HelmTenant> {
    const { chartSource } = opts;

    const allowedCharts = await this.conf.getCharts();

    if (!chartSource) throw new Error('chartSource is required');

    if (allowedCharts && !allowedCharts.whitelist.includes(chartSource))
      throw new Error('Chart not whitelisted');

    try {
      return await this.createSupabaseTenant({
        projectId,
        userId,
        opts,
        clusterId,
      });
    } catch (err) {}
    return this.createHelmTenant({ projectId, userId, opts, clusterId });
  }

  async createHelmTenant({
    userId,
    projectId,
    opts,
    clusterId,
  }: {
    projectId: string;
    userId: string;
    opts: ChartOpts;
    clusterId: string;
  }) {
    const now = Date.now();

    const newTenant: HelmTenant = {
      ...opts.env,
      id: projectId,
      name: opts.chartSource,
      user: userId,
      created: now,
      updated: now,
      serviceStatus: 'on',
      chartSource: opts.chartSource,
      defaultValues: opts.defaultValues,
      chartVersion: opts.chartVersion as string,
      region: 'default',
      tenantChart: opts.chartSource,
      created_at: now.toString(),
      clusterId,
      boundFQDN: opts.boundFQDN,
      boundPort: opts.boundPort,
    };

    await secretsClient.kvV2Write(
      `tenants/${userId}/${clusterId}/${projectId}`,
      'secret',
      {
        data: newTenant,
      },
    );

    return newTenant;
  }

  async createSupabaseTenant({
    userId,
    projectId,
    opts,
    clusterId,
  }: {
    projectId: string;
    userId: string;
    opts: ChartOpts;
    clusterId: string;
  }) {
    const { bootstrapSQL } = opts;
    const supaManagementClient = await this.createSupaClient(userId);
    const dbCreds = createPostgresCredentials();
    const fullRole = `${dbCreds.user}.${projectId}`;

    const { data: supaKeys } = await supaManagementClient.getProjectApiKeys(
      projectId,
      { reveal: true },
    );
    if (!supaKeys.length) {
      throw 'supabase_error';
    }
    const SUPABASE_ANON_KEY = supaKeys.find((k) => k.name === 'anon')
      ?.api_key as string;

    const TENANT_SECRET_KEY = generateSecurePassword();
    const project = await getProject(supaManagementClient, projectId);
    const SUPABASE_HOST = `https://${projectId}.supabase.co`;

    // 1. Tenant role + generic public-schema grants. Always runs; idempotent.
    await supaManagementClient.applyAMigration(projectId, {
      query: createTenantRoleQuery(dbCreds, projectId),
      name: 'opentenant-role',
    });

    if (bootstrapSQL?.trim()) {
      await supaManagementClient.applyAMigration(projectId, {
        query: renderBootstrap(bootstrapSQL, {
          role: fullRole,
          userId,
          projectId,
          database: dbCreds.database,
        }),
        name: 'app-bootstrap',
      });
    }

    const poolerConfig = (await supaManagementClient.getPoolerConfig(projectId))
      .data?.[0];
    const now = Date.now();

    const newTenant: SupabaseTenant = {
      ...project,
      ...opts.env,
      clusterId,
      id: projectId,
      user: userId,
      created: now,
      updated: now,
      serviceStatus: 'on',
      chartSource: opts.chartSource,
      chartVersion: opts.chartVersion,
      defaultValues: opts.defaultValues,
      bootstrapSQL,
      db: {
        host: poolerConfig.db_host,
        port: poolerConfig.db_port as number,
        user: fullRole,
        password: dbCreds.password,
        database: dbCreds.database,
      },
      DB_HOST: poolerConfig.db_host,
      DB_USER: fullRole,
      DB_PORT: poolerConfig.db_port as number,
      DB_PASSWORD: dbCreds.password,
      DB_NAME: dbCreds.database,
      TENANT_SECRET_KEY,
      TENANT_SERVICE_KEY: '',
      TENANT_WORKER_LOGIN,
      TENANT_USER_ID: userId,
      IS_SUPABASE_PLATFORM: true,
      SUPABASE_ANON_KEY,
      PLATFORM_HOST,
      SUPABASE_HOST,
      S3_REGION: project.region,
      S3_ENDPOINT: `https://${projectId}.storage.supabase.co/storage/v1/s3`,
      PIPELINES_API_ENABLED: true,
      SUPABASE_PROJECT_ID: projectId,
      boundFQDN: opts.boundFQDN,
      boundPort: opts.boundPort,
    };

    await secretsClient.kvV2Write(
      `tenants/${userId}/${clusterId}/${projectId}`,
      'secret',
      {
        data: newTenant,
      },
    );
    return newTenant;
  }

  async validateUserTenantServiceKey(
    key: string,
    userId: string,
  ): Promise<boolean> {
    const users = (
      await secretsClient.kvV2List(
        'users',
        'secret',
        vault.SecretsApiKvV2ListListEnum.TRUE,
      )
    ).keys;

    if (!users) throw 'no_users';

    const vaultRes = await secretsClient.kvV2Read(
      `users/${userId}/key`,
      'secret',
    );

    const secretKey = (vaultRes.data as { secretKey: string }).secretKey;

    if (secretKey === key) return true;

    return false;
  }

  async getOrCreateTenantServiceKey(userId: string): Promise<string> {
    try {
      const tenantServiceKey = (
        await secretsClient.kvV2Read(`users/${userId}/key`, 'secret')
      ).data as { secretKey: string };
      return tenantServiceKey.secretKey;
    } catch (err) {
      console.info('error on lookup for tenant service key', err);
    }
    const secretKey = generateSecurePassword();

    await secretsClient.kvV2Write(`users/${userId}/key`, 'secret', {
      data: { secretKey },
    });

    return secretKey;
  }

  async getUserIdByEmail(
    profile: {
      email: string;
      user_name: string;
    },
    ctx: SupabaseContext,
  ) {
    const email = profile.email;
    if (!email) throw 'no_email';

    const existingUser = await this.userRepo.findOneBy({ email });

    let userId = existingUser?.id;

    if (!userId) {
      const { data: newuser, error: createUserError } =
        await ctx.supabaseAdmin.auth.admin.createUser({
          email,
          user_metadata: { name: profile.user_name },
        });

      if (createUserError) throw createUserError;

      userId = newuser.user.id;
    }
    return userId;
  }
  async listTenants(
    userId: string,
    clusterId: string,
  ): Promise<SupabaseTenant[]> {
    const prefix = `tenants/${userId}/${clusterId}`;
    let keys: string[] = [];
    try {
      const r = await secretsClient.kvV2List(
        prefix,
        'secret',
        vault.SecretsApiKvV2ListListEnum.TRUE,
      );
      keys = (r.keys ?? []).map((k) => k.replace(/\/$/, ''));
    } catch {
      return [];
    }
    const out: SupabaseTenant[] = [];
    for (const id of keys) {
      try {
        out.push(
          (await secretsClient.kvV2Read(`${prefix}/${id}`, 'secret'))
            .data as SupabaseTenant,
        );
      } catch {
        /* skip unreadable */
      }
    }
    return out;
  }
}
