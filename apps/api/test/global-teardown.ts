import { Client } from 'pg';

export default async function globalTeardown(): Promise<void> {
  const pg = (globalThis as { __MBR_PG__?: { stop(): Promise<void> } }).__MBR_PG__;
  if (pg) {
    await pg.stop(); // embedded server and its temp data dir go away together
    return;
  }
  const base = process.env.TEST_PG_ADMIN_BASE;
  const name = process.env.TEST_DB_NAME;
  if (!base || !name) return;
  const admin = new Client({ connectionString: base });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}
