import { CamelCasePlugin, Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import { pgConfig } from './pg-connection';
import type { Database } from './schema';

// bigint (int8) -> string, numeric -> string (pg defaults); keep money exact.
types.setTypeParser(types.builtins.INT8, (v) => v);
// date -> 'YYYY-MM-DD' (a calendar day, not an instant; avoids server-timezone shifts).
types.setTypeParser(types.builtins.DATE, (v) => v);

export function createKysely(connectionString: string, max = 10): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new Pool({ ...pgConfig(connectionString), max, idleTimeoutMillis: 30_000 }),
    }),
    plugins: [new CamelCasePlugin()],
  });
}
