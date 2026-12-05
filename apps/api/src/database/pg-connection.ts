import type { ClientConfig } from 'pg';

/**
 * TLS for database connections, controlled by `DATABASE_SSL`:
 *   - unset / `disable`: whatever the connection string says (local dev, tests);
 *   - `require`: encrypt, but do not verify the server certificate (libpq's
 *     `sslmode=require`). Managed poolers such as Supabase's Supavisor present a
 *     certificate signed by the provider's own CA, which Node does not trust;
 *   - `verify`: encrypt and verify, against `DATABASE_SSL_CA` (PEM) when set.
 *
 * node-postgres lets `sslmode` in the URL override an explicit `ssl` option and
 * treats `sslmode=require` as full verification, so when DATABASE_SSL is set the
 * ssl* query parameters are removed from the URL and the option above wins.
 */
export function pgConfig(connectionString: string, env: NodeJS.ProcessEnv = process.env): ClientConfig {
  const mode = (env.DATABASE_SSL ?? '').trim().toLowerCase();
  if (!mode || mode === 'disable') return { connectionString };
  if (mode !== 'require' && mode !== 'verify') {
    throw new Error(`DATABASE_SSL must be one of disable | require | verify (got "${mode}")`);
  }
  const url = new URL(connectionString);
  for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) url.searchParams.delete(k);
  const ca = env.DATABASE_SSL_CA?.trim();
  return {
    connectionString: url.toString(),
    ssl: mode === 'require' ? { rejectUnauthorized: false } : { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
  };
}

/**
 * Connection string for another login role on the same server: same host, port,
 * database and options, different user and password. A pooler routing suffix in
 * the user name (Supabase: `postgres.<project-ref>`) is kept, so the result is
 * `<role>.<project-ref>`.
 */
export function deriveRoleUrl(adminUrl: string, role: string, password: string): string {
  const u = new URL(adminUrl);
  const user = decodeURIComponent(u.username);
  const dot = user.indexOf('.');
  u.username = encodeURIComponent(dot >= 0 ? `${role}${user.slice(dot)}` : role);
  u.password = encodeURIComponent(password);
  return u.toString();
}
