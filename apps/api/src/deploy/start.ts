/**
 * Container entry point for single-service deployments (Render + Supabase).
 *
 *   1. Derives the two runtime connection strings from DATABASE_ADMIN_URL when
 *      they are not given explicitly, so only ONE string has to be pasted:
 *        DATABASE_URL           -> login role furoo_app      (NO BYPASSRLS)
 *        PLATFORM_DATABASE_URL  -> login role furoo_platform (operator/seed)
 *      Same host, port, database and options as the admin string; passwords
 *      come from APP_DB_PASSWORD / PLATFORM_DB_PASSWORD. A pooler-style user
 *      (`postgres.<project-ref>`) keeps its `.<project-ref>` routing suffix.
 *   2. Runs the migrations (idempotent; also creates/updates both login roles).
 *   3. Seeds the demo companies when SEED_DEMO=true and the database is empty.
 *   4. Starts the API (which also serves the front-ends when STATIC_DIR is set).
 */
import { migrate } from '../database/migrator';
import { deriveRoleUrl as deriveUrl } from '../database/pg-connection';
import { createKysely } from '../database/create-kysely';
import { seedDemo } from '../database/seed/seed';

const log = (m: string) => console.log(`[start] ${m}`);

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}

async function withRetry<T>(what: string, fn: () => Promise<T>, attempts = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      const wait = Math.min(30_000, 2_000 * i);
      log(`${what} failed (${(err as Error).message}); retry ${i}/${attempts - 1} in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function main(): Promise<void> {
  const adminUrl = required('DATABASE_ADMIN_URL');
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = deriveUrl(adminUrl, 'furoo_app', required('APP_DB_PASSWORD'));
  }
  if (!process.env.PLATFORM_DATABASE_URL) {
    process.env.PLATFORM_DATABASE_URL = deriveUrl(adminUrl, 'furoo_platform', required('PLATFORM_DB_PASSWORD'));
  }

  const ran = await withRetry('migrate', () =>
    migrate({ adminUrl, appUrl: process.env.DATABASE_URL, platformUrl: process.env.PLATFORM_DATABASE_URL, log: (m) => log(m) }),
  );
  log(`migrations done (${ran.length} new)`);

  if (process.env.SEED_DEMO === 'true') {
    // A freshly created login role can take a moment to be visible to a pooler.
    await withRetry('seed', async () => {
      const db = createKysely(process.env.PLATFORM_DATABASE_URL!, 2);
      try {
        const { n } = await db
          .selectFrom('tenants')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow();
        if (Number(n) > 0) {
          log('demo data: database already has companies, not seeding');
          return;
        }
        log('demo data: empty database, seeding the demo companies');
        await seedDemo(db, { log: (m) => log(m) });
      } finally {
        await db.destroy();
      }
    });
  }

  // Start the API in this process.
  await import('../main');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
