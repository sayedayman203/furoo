import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PERMISSIONS } from '@mbr/shared';
import { Client } from 'pg';
import { pgConfig } from './pg-connection';

/** `apps/api/migrations`, resolved the same from `src/` (tests) and `dist/` (CLI). */
export const MIGRATIONS_DIR = resolve(__dirname, '../../migrations');

export interface MigrateOptions {
  /** Owner/superuser connection used for DDL. */
  adminUrl: string;
  /** Login roles to provision from their connection strings. */
  appUrl?: string;
  platformUrl?: string;
  log?: (message: string) => void;
}

/**
 * Applies pending SQL migrations in order (each in its own transaction),
 * provisions the two login roles, and syncs the permission catalogue.
 */
export async function migrate(opts: MigrateOptions): Promise<string[]> {
  const log = opts.log ?? (() => {});
  const client = new Client(pgConfig(opts.adminUrl));
  await client.connect();
  try {
    await client.query(`create table if not exists schema_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    )`);
    // Serialise concurrent migrators (e.g. several API replicas booting).
    await client.query(`select pg_advisory_lock(hashtext('mbr_schema_migrations'))`);

    const applied = new Set((await client.query<{ version: string }>('select version from schema_migrations')).rows.map((r) => r.version));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    const ran: string[] = [];

    for (const file of files) {
      if (applied.has(file)) continue;
      const body = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(body);
        await client.query('insert into schema_migrations (version) values ($1)', [file]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      ran.push(file);
      log(`applied ${file}`);
    }

    // Savepoints need a transaction; the role statements are tiny.
    await client.query('begin');
    try {
      if (opts.appUrl) await ensureLoginRole(client, opts.appUrl, 'mbr_app', false, log);
      if (opts.platformUrl) await ensureLoginRole(client, opts.platformUrl, 'mbr_platform', true, log);
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    }
    await syncPermissions(client);
    log(`permission catalogue synced (${PERMISSIONS.length} permissions)`);

    await client.query(`select pg_advisory_unlock(hashtext('mbr_schema_migrations'))`);
    return ran;
  } finally {
    await client.end();
  }
}

/**
 * Postgres role name for the user in a connection string. Pooled connections to
 * some managed providers (e.g. Supabase's Supavisor) log in as `role.projectref`;
 * the part after the first dot routes to the project and is not part of the role
 * name. Our own role names never contain a dot.
 */
export function roleNameFromUrl(url: string): string {
  const user = decodeURIComponent(new URL(url).username);
  return user.split('.')[0]!;
}

/**
 * Creates/updates the login role named in a connection string and makes it a
 * member of its group role. BYPASSRLS is a role attribute and is not inherited
 * through membership, so it is set (or explicitly cleared) on the login role.
 *
 * On managed Postgres the migration user is not a superuser. It can only grant
 * BYPASSRLS if it holds it itself (PostgreSQL 16+); when it cannot, the platform
 * role is created without it and still sees every row through the
 * `platform_access` policies (migration 0006), which apply to members of
 * `mbr_platform` only.
 */
async function ensureLoginRole(client: Client, url: string, group: string, bypassRls: boolean, log: (m: string) => void): Promise<void> {
  const user = roleNameFromUrl(url);
  if (!user) throw new Error(`No user in connection string for ${group}`);
  const password = decodeURIComponent(new URL(url).password);

  const existing = await client.query<{ bypass: boolean }>('select rolbypassrls as bypass from pg_roles where rolname = $1', [user]);
  const current = existing.rows[0];
  const verb = current ? 'alter' : 'create';
  const stmt = async (attr: string) =>
    (
      await client.query<{ stmt: string }>(`select format('${verb} role %I with login %s password %L', $1::text, $2::text, $3::text) as stmt`, [
        user,
        attr,
        password,
      ])
    ).rows[0]!.stmt;
  // Only name the BYPASSRLS attribute when it has to change: a non-superuser
  // without BYPASSRLS may not mention it at all in ALTER ROLE, even to clear it.
  const attrFor = (want: boolean) =>
    current ? (current.bypass === want ? '' : want ? 'bypassrls' : 'nobypassrls') : want ? 'bypassrls' : 'nobypassrls';
  if (bypassRls && attrFor(true) !== '') {
    await client.query('savepoint login_role');
    try {
      await client.query(await stmt(attrFor(true)));
      await client.query('release savepoint login_role');
    } catch (err) {
      if ((err as { code?: string }).code !== '42501') throw err;
      await client.query('rollback to savepoint login_role');
      await client.query(await stmt(current ? '' : 'nobypassrls'));
      log(`${user}: cannot grant BYPASSRLS here; relying on the platform_access policies instead`);
    }
  } else {
    await client.query(await stmt(attrFor(bypassRls)));
  }
  const grant = await client.query<{ stmt: string }>(`select format('grant %I to %I', $1::text, $2::text) as stmt`, [group, user]);
  await client.query(grant.rows[0]!.stmt);
}

async function syncPermissions(client: Client): Promise<void> {
  await client.query('begin');
  try {
    for (const p of PERMISSIONS) {
      await client.query(
        `insert into permissions (code, module, scope, milestone, name_en, name_ar)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (code) do update set module = excluded.module, scope = excluded.scope,
           milestone = excluded.milestone, name_en = excluded.name_en, name_ar = excluded.name_ar`,
        [p.code, p.module, p.scope, p.milestone, p.en, p.ar],
      );
    }
    await client.query('delete from permissions where not (code = any($1::text[]))', [PERMISSIONS.map((p) => p.code)]);
    // System roles (each tenant's Owner) always hold the full catalogue, including
    // permissions added by later releases.
    await client.query(`insert into role_permissions (tenant_id, role_id, permission_code)
      select r.tenant_id, r.id, p.code from roles r cross join permissions p where r.is_system
      on conflict do nothing`);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  }
}
