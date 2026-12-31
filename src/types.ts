import { V1ProjectWithDatabaseResponseStatus } from 'supabase-management-js';
import { getProject } from './tenant/supabase';
import { ApiProperty } from '@nestjs/swagger';
import { ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import type { Platform } from 'git-adapter';

/** The parts of a chart's values.schema.json that the UI can use. */
export class JsonSchemaDto {
  @ApiPropertyOptional({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  })
  type?: string | string[];

  @ApiPropertyOptional()
  title?: string;

  @ApiPropertyOptional()
  description?: string;

  @ApiPropertyOptional({ nullable: true })
  default?: unknown;

  @ApiPropertyOptional({ type: 'array', items: {} })
  enum?: unknown[];

  @ApiPropertyOptional({ type: [String] })
  required?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(JsonSchemaDto) },
  })
  properties?: Record<string, JsonSchemaDto>;
}

export class ChartValuesDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  values!: Record<string, unknown>;

  @ApiProperty({ type: () => JsonSchemaDto, nullable: true })
  schema!: JsonSchemaDto | null;
}

export class SupabaseSession {
  @ApiProperty()
  created: number;
  @ApiProperty()
  expires: number;
  @ApiProperty()
  refresh_token: string;
  @ApiProperty()
  refreshToken?: string;
  @ApiProperty()
  accessToken?: string;
  @ApiProperty()
  access_token: string;
}

export class applyMigrationDTO {
  @ApiProperty()
  projectId: string;
  @ApiProperty()
  sql: string;
  @ApiProperty()
  name: string;
}

export interface SupabaseTenant extends Awaited<ReturnType<typeof getProject>> {
  id: string;
  created: number;
  updated: number;
  user: string;
  clusterId: string;
  chartSource: string; // e.g. 'oci://ghcr.io/ffmpeglab/server-chart' or 'minio/minio'
  chartVersion?: string; // optional; empty = chart default
  defaultValues?: object; // merged into helm values
  bootstrapSQL?: string; // optional Vault path to shared values (see below)
  serviceStatus: 'on' | 'off';
  tenantChart?: string;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
  DB_HOST: string;
  DB_USER: string;
  DB_PORT: number;
  DB_PASSWORD: string;
  DB_NAME: string;
  TENANT_SECRET_KEY: string;
  TENANT_SERVICE_KEY: string;
  TENANT_USER_ID: string;
  TENANT_WORKER_LOGIN: string;
  SUPABASE_ANON_KEY: string;
  PLATFORM_HOST: string;
  S3_REGION: string;
  SUPABASE_HOST: string;
  S3_ENDPOINT: string;
  IS_SUPABASE_PLATFORM: boolean;
  PIPELINES_API_ENABLED: boolean;
  SUPABASE_PROJECT_ID: string;
  /** FQDN this tenant is reachable at (managed by src/k8s/dns). */
  boundFQDN?: string;
  /** Port the tenant service listens on behind the ingress (default 80). */
  boundPort?: number;
  /** K8s namespace hosting the tenant service (default: opentenant-<projectId>). */
  namespace?: string;
  /** Service name to route to (default: the project id). */
  serviceName?: string;
}

export class ConnectResponseDTO {
  @ApiProperty()
  status: 'on' | 'off';
  @ApiProperty()
  error: string;
}

export interface SupabaseProfile {
  gotrue_id: string;
  primary_email: string;
  username: string;
}

export class ConnectRedirectResponseDTO {
  @ApiProperty()
  redirectUri: string;
}

export class SupabaseTenantDTO implements Omit<
  SupabaseTenant,
  | 'db'
  | 'DB_HOST'
  | 'DB_USER'
  | 'DB_PORT'
  | 'DB_PASSWORD'
  | 'DB_NAME'
  | 'database'
  | 'organization_id'
  | 'organization_slug'
  | '(Missing)'
  | 'TENANT_SERVICE_KEY'
  | 'TENANT_SECRET_KEY'
  | 'TENANT_USER_ID'
  | 'TENANT_WORKER_LOGIN'
  | 'SUPABASE_ANON_KEY'
  | 'PLATFORM_HOST'
  | 'S3_REGION'
  | 'S3_ENDPOINT'
  | 'IS_SUPABASE_PLATFORM'
  | 'SUPABASE_HOST'
  | 'SUPABASE_PROJECT_ID'
  | 'PIPELINES_API_ENABLED'
> {
  @ApiProperty()
  id: string;
  @ApiProperty()
  clusterId: string;
  @ApiProperty()
  created: number;
  @ApiProperty()
  updated: number;
  @ApiProperty()
  user: string;
  @ApiProperty()
  serviceStatus: 'on' | 'off';
  @ApiProperty()
  region: string;
  @ApiProperty()
  tenantChart: string;
  @ApiProperty()
  ref: string;
  @ApiProperty()
  chartSource: string;
  @ApiProperty()
  chartVersion: string;
  @ApiProperty()
  bootstrapSQL: string;
  @ApiProperty({ enum: V1ProjectWithDatabaseResponseStatus })
  status: V1ProjectWithDatabaseResponseStatus;
  @ApiProperty()
  name: string;
  @ApiProperty()
  created_at: string;
  @ApiProperty({ required: false })
  boundFQDN?: string;

  @ApiProperty({ required: false })
  boundPort?: number;

  @ApiProperty({ required: false })
  namespace?: string;

  @ApiProperty({ required: false })
  serviceName?: string;
}

export class HelmTenant {
  @ApiProperty()
  id: string;
  @ApiProperty()
  created: number;
  @ApiProperty()
  updated: number;
  @ApiProperty()
  user: string;
  @ApiProperty()
  serviceStatus: 'on' | 'off';
  @ApiProperty()
  region: string;
  @ApiProperty()
  tenantChart: string;
  @ApiProperty()
  chartSource: string;
  @ApiProperty()
  chartVersion: string;
  @ApiProperty()
  name: string;
  @ApiProperty()
  created_at: string;
  @ApiProperty()
  clusterId: string;
  @ApiProperty({ required: false })
  defaultValues?: Record<string, unknown>;
  @ApiProperty({ required: false })
  boundFQDN?: string;

  @ApiProperty({ required: false })
  boundPort?: number;

  @ApiProperty({ required: false })
  namespace?: string;

  @ApiProperty({ required: false })
  serviceName?: string;
}

export class PipelineConfig {
  @ApiProperty()
  id: string;
  @ApiProperty()
  repoFullName: string; // e.g. "owner/repo" or "group/project"
  @ApiProperty()
  platform: Platform;
  @ApiProperty()
  path: string; // path inside the repo e.g. ".ffmpeglab/pipeline.yml"
  @ApiProperty()
  ref: string; // branch/tag
  @ApiProperty()
  projectId: string; // Supabase project ID to apply migrations to
  @ApiProperty()
  status: 'on' | 'off';
  @ApiProperty()
  createdAt: number;
  @ApiProperty()
  updatedAt: number;
  @ApiProperty()
  lastCommitSha?: string;
}

export interface RepoSession {
  accessToken: string;
  refreshToken?: string;
  created: number;
  expires: number;
}
export class CreatePipelineDTO {
  @ApiProperty()
  platform: Platform;

  @ApiProperty({ example: 'acme/video-api' })
  repoFullName: string;

  @ApiProperty({
    example: '.opentenant/migrations',
    description:
      'Directory in the repo containing ordered *.sql migrations. Applied ' +
      'in lexical filename order; applied files are tracked by SHA-256.',
  })
  path: string;

  @ApiProperty({ example: 'main' })
  ref: string;

  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  projectId: string;

  @ApiProperty({
    required: false,
    description:
      'Required if the tenant does not exist yet. Ignored if it does — ' +
      'the tenant record is authoritative for the chart.',
  })
  chartSource?: string;

  @ApiProperty({ required: false })
  chartVersion?: string;

  @ApiProperty({ required: false })
  defaultValues?: Record<string, unknown>;

  @ApiProperty({ required: false })
  bootstrapSQL?: string;
}
export class AppliedMigrationDTO {
  @ApiProperty() name: string;
  @ApiProperty() checksum: string;
  @ApiProperty() appliedAt: number;
}

export class MigrationStatusDTO {
  @ApiProperty({ type: [AppliedMigrationDTO] })
  applied: AppliedMigrationDTO[];
}

export class ApplyMigrationsResultDTO {
  @ApiProperty({ type: [String] })
  applied: string[];
  @ApiProperty({ type: [String] })
  skipped: string[];
}

export class UpdatePipelineDTO {
  @ApiProperty({ required: false })
  path?: string;
  @ApiProperty({ required: false })
  ref?: string;
  @ApiProperty({ enum: ['on', 'off'], required: false })
  status?: 'on' | 'off';
}

export interface GitHubInstallation {
  installationId: number;
  installationToken: string;
  created: number;
}

export interface ChartOpts {
  chartSource: string;
  chartVersion?: string;
  defaultValues?: Record<string, unknown>;
  bootstrapSQL?: string;
  env: { [key: string]: string };
  /** Optional DNS/ingress binding baked into the tenant at creation time. */
  boundFQDN?: string;
  boundPort?: number;
}

export class ConnectProjectDTO implements ChartOpts {
  @ApiProperty({ example: 'oci://ghcr.io/ffmpeglab/server-chart' })
  chartSource: string;

  @ApiProperty({ required: false })
  chartVersion?: string;

  @ApiProperty({ required: false })
  defaultValues?: Record<string, unknown>;

  @ApiProperty({ required: true })
  env: Record<string, string>;

  @ApiProperty({
    required: false,
    description:
      'Run once during tenant creation, after the tenant role exists.',
  })
  bootstrapSQL?: string;
  @ApiProperty({ required: false, example: 'api.acme.example.com' })
  boundFQDN?: string;

  @ApiProperty({ required: false, example: 8080, default: 80 })
  boundPort?: number;
}

export interface APIKeyData {
  key: string;
  roles: string[];
  expiration: Date;
}

export type ExtendedRequest = Request & {
  user: { id: string; data: APIKeyData };
};
