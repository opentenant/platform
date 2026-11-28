import fs from 'node:fs';
// export const initSql = fs.readFileSync(
//   __dirname.replace('dist', '').replace('src', '') + 'init.sql',
//   'utf-8',
// );
export function createPostgresCredentials() {
  const user = `opentenant_${Date.now()}`;
  const password = generateSecurePassword();
  const database = 'postgres';
  return { user, password, database };
}

/**
 * Generic tenant-role creation. Grants on the public schema are enough for
 * most apps; anything beyond that (custom schemas, pgmq queues, app-specific
 * tables) belongs in the app's bootstrapSQL, templated with {{role}}.
 */
export function createTenantRoleQuery(
  creds: { user: string; password: string; database: string },
  projectId: string,
): string {
  const role = `"${creds.user}.${projectId}"`;
  return `
    CREATE USER ${role} WITH PASSWORD '${creds.password}' CREATEDB;
    GRANT USAGE ON SCHEMA public TO ${role};
    GRANT ALL ON ALL TABLES IN SCHEMA public TO ${role};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${role};
    GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO ${role};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON TABLES TO ${role};
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT ALL ON SEQUENCES TO ${role};
  `;
}

/**
 * Replaces {{var}} placeholders in a bootstrap template. Unknown keys are
 * left as empty strings rather than throwing — bootstrap SQL is data, not
 * code, and a typo'd placeholder should surface in the SQL error, not as a
 * silent no-op.
 */
export function renderBootstrap(
  template: string,
  ctx: Record<string, string>,
): string {
  return template.replace(
    /\{\{\s*(\w+)\s*\}\}/g,
    (_, k: string) => ctx[k] ?? '',
  );
}

export function createPostgresqlQueryForCredentials(creds: {
  user: string;
  password: string;
  database: string;
}) {
  return `
    CREATE USER ${creds.user} WITH PASSWORD '${creds.password}' CREATEDB;
    GRANT ALL on table public.render to ${creds.user};
    GRANT ALL on table public.pipeline to ${creds.user};
    GRANT ALL on table public.log_piece to ${creds.user};
    GRANT ALL on table public.api_key to ${creds.user};
    GRANT ALL ON SCHEMA PGMQ TO ${creds.user};
    GRANT ALL on table pgmq.q_renders to ${creds.user};
    GRANT ALL on table pgmq.q_render to ${creds.user};
    GRANT ALL on table pgmq.q_file to ${creds.user};
    GRANT ALL on table pgmq.q_logs to ${creds.user};
    GRANT ALL on table pgmq.a_renders to ${creds.user};
    GRANT ALL on table pgmq.a_render to ${creds.user};
    GRANT ALL on table pgmq.a_file to ${creds.user};
    GRANT ALL on table pgmq.a_logs to ${creds.user};
  `;
}

export function generateSecurePassword() {
  const array = new Uint32Array(10);
  return crypto.getRandomValues(array).join('').toString();
}

export function extractTokenFromHeader(request: Request): string | undefined {
  const auth =
    (request.headers as any).authorization ||
    request.headers.get('authorization');
  const token = auth.replace('Bearer ', '');
  return token;
}
