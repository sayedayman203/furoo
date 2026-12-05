#!/usr/bin/env node
// Runs a real PostgreSQL 17 server from the `embedded-postgres` npm binaries, for
// machines without Docker. Data lives in $PG_LOCAL_DIR (default: apps/api/.local/pg, gitignored).
//
//   npm run db:local            # start, create the database, keep running (Ctrl+C stops)
//
// Connection: postgres://postgres:postgres@localhost:$PG_LOCAL_PORT/multibranch
// With Docker available, `docker compose up -d` is the equivalent.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const databaseDir = process.env.PG_LOCAL_DIR ?? join(import.meta.dirname, '..', '.local', 'pg');
const port = Number(process.env.PG_LOCAL_PORT ?? 54329);
const database = process.env.PG_LOCAL_DB ?? 'multibranch';
const fresh = !existsSync(join(databaseDir, 'PG_VERSION'));

const pg = new EmbeddedPostgres({
  databaseDir,
  port,
  user: 'postgres',
  password: 'postgres',
  persistent: true,
  // Postgres refuses to run as root (e.g. inside CI containers); run it as a
  // dedicated `postgres` OS user instead.
  createPostgresUser: true,
  onLog: () => {},
});

if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase(database);

console.log(`PostgreSQL ready on postgres://postgres:postgres@localhost:${port}/${database}`);
console.log(`Data directory: ${databaseDir}. Press Ctrl+C to stop.`);

const shutdown = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
