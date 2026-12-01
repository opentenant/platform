import * as vault from 'vault-client-typescript';
import { Users } from './model/user.entity';
import { TF } from './model/tf.entity';
import { LogPiece } from './model/logpiece.entity';

export const SUPABASE_PLATFORM = 'https://api.supabase.com/';

export const PLATFORM_HOST = process.env.PLATFORM_HOST as string;
export const WEBAPP_BASE = process.env.WEBAPP_HOST as string; // e.g. https://webapp.ffmpeglab.com/webapp

export const config = {
  db: {
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT || '5432', 10),
    username: process.env.DB_USER,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    entities: [Users, TF, LogPiece],
    synchronize: false,
  },
  queue: {
    db: {
      host: process.env.QUEUE_DB_HOST,
      port: parseInt(process.env.QUEUE_DB_PORT || '5432', 10),
      username: process.env.QUEUE_DB_USER,
      user: process.env.QUEUE_DB_USER,
      password: process.env.QUEUE_DB_PASSWORD,
      database: process.env.QUEUE_DB_NAME,
    },
    task: process.env.TASK_QUEUE || 'task',
    name: process.env.RENDER_QUEUE || 'render',
    logs: process.env.LOGS_QUEUE || 'logs',
    file: process.env.FILE_QUEUE || 'file',
    isTaskRunner: process.env.IS_TASK_RUNNER === 'true' ? true : false,
    isRenderRunner: process.env.IS_RENDER_RUNNER === 'true' ? true : false,
    isLogsRunner: process.env.IS_LOGS_RUNNER === 'true' ? true : false,
    isFileRunner: process.env.IS_FILE_RUNNER === 'true' ? true : false,
  },
  clientId: process.env.SUPA_CONNECT_CLIENT_ID,
  clientSecret: process.env.SUPA_CONNECT_CLIENT_SECRET,
  authorizationUri: 'https://api.supabase.com/v1/oauth/authorize',
  accessTokenUri: 'https://api.supabase.com/v1/oauth/token',
  customGitlabHost:
    process.env.CUSTOM_GITLAB_HOST || 'https://gitlab.ffmpeglab.com',
  githubAgentUser: process.env.GITHUB_USER_AGENT || 'opentenants',
  gitlabComAgentUser: process.env.GITLAB_COM_AGENT_USER || 'opentenants',
  customGitlabAgentUser: process.env.GITLAB_AGENT_USER || 'opentenants',
  redirectUri: PLATFORM_HOST + '/platform/oauth2/callback',
  supabaseConnectRedirect:
    process.env.WEBAPP_HOST + '/pipelines?showPipelineTemplates=true',
  gitConnectRedirect: process.env.WEBAPP_HOST + '/editor',
};

export const TENANT_WORKER_LOGIN = process.env.TENANT_WORKER_LOGIN ?? '';
export const SUPABASE_URL = process.env.SUPABASE_URL;
export const SUPABASE_PUBLISHABLE_KEY = process.env
  .SUPABASE_PUBLISHABLE_KEY as string;
export const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY as string;
export const SUPABASE_JWKS_URL = process.env.SUPABASE_JWKS_URL as string;

export const PLATFORM_PORT = process.env.PLATFORM_PORT ?? 7001;

export const organizationsUri = SUPABASE_PLATFORM + 'v1/organizations';

export const profileUri = SUPABASE_PLATFORM + 'v1/profile';

export const vaultClientConfig = new vault.Configuration({
  basePath: process.env.VAULT_URL,
  headers: {
    'X-Vault-Token': process.env.VAULT_TOKEN as string,
  },
});

export const vaultAddress = process.env.VAULT_ADDR as string;

export const vaultToken = process.env.VAULT_TOKEN as string;
export const supabaseEnv = {
  url: SUPABASE_URL,
  publishableKeys: {
    default: SUPABASE_PUBLISHABLE_KEY,
  },
  secretKeys: { default: SUPABASE_SECRET_KEY as string },
  jwks: new URL(SUPABASE_JWKS_URL as string),
};

export default {};
