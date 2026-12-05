import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { migrate } from '../src/database/migrator';

/**
 * Gives the test run a fresh, migrated database on a REAL PostgreSQL server -
 * RLS semantics are the point of these tests, so no mocks or in-memory fakes.
 *
 *  - TEST_PG_ADMIN_URL set (CI, docker compose): creates a throwaway database
 *    on that server, e.g. postgres://postgres:postgres@localhost:5432/postgres
 *  - otherwise: boots PostgreSQL 17 from the `embedded-postgres` npm binaries.
 */
export default async function globalSetup(): Promise<void> {
  let adminBase = process.env.TEST_PG_ADMIN_URL;

  if (!adminBase) {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const port = 55_000 + Math.floor(Math.random() * 5_000);
    const pg = new EmbeddedPostgres({
      databaseDir: mkdtempSync(join(tmpdir(), 'mbr-test-pg-')),
      port,
      user: 'postgres',
      password: 'postgres',
      persistent: false,
      createPostgresUser: true,
      postgresFlags: ['-c', 'shared_buffers=32MB', '-c', 'fsync=off', '-c', 'max_connections=40'],
      onLog: () => {},
    });
    await pg.initialise();
    await pg.start();
    (globalThis as { __MBR_PG__?: unknown }).__MBR_PG__ = pg;
    adminBase = `postgres://postgres:postgres@localhost:${port}/postgres`;
  }

  const dbName = `mbr_test_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: adminBase });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  await admin.end();

  const withDb = (url: string, user?: string, password?: string) => {
    const u = new URL(url);
    u.pathname = `/${dbName}`;
    if (user) u.username = user;
    if (password) u.password = password;
    return u.toString();
  };

  const env = {
    TEST_PG_ADMIN_BASE: adminBase,
    TEST_DB_NAME: dbName,
    DATABASE_ADMIN_URL: withDb(adminBase),
    DATABASE_URL: withDb(adminBase, 'mbr_test_app', 'test-app-pw'),
    PLATFORM_DATABASE_URL: withDb(adminBase, 'mbr_test_platform', 'test-platform-pw'),
  };
  Object.assign(process.env, env);

  await migrate({ adminUrl: env.DATABASE_ADMIN_URL, appUrl: env.DATABASE_URL, platformUrl: env.PLATFORM_DATABASE_URL });
}
