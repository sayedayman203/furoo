import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, sql, Transaction } from 'kysely';
import { APP_CONFIG, AppConfig } from '../config/config';
import { createKysely } from './create-kysely';
import type { Database } from './schema';
import { TenantContext, tenantContextStorage } from './tenant-context';

export interface RunOptions {
  userId?: string | null;
  ip?: string | null;
}

/**
 * Database access for tenant traffic. Connects as the RLS-enforced role.
 * There is deliberately no way to get a query builder outside a tenant
 * transaction: repositories call `db()` which throws when no context exists.
 */
@Injectable()
export class TenantDb implements OnApplicationShutdown {
  private readonly kysely: Kysely<Database>;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.kysely = createKysely(config.DATABASE_URL, config.DATABASE_POOL_MAX);
  }

  /** Runs `fn` in a transaction scoped to `tenantId`; RLS sees only that tenant. */
  async run<T>(tenantId: string, fn: (trx: Transaction<Database>) => Promise<T>, opts: RunOptions = {}): Promise<T> {
    return this.kysely.transaction().execute(async (trx) => {
      await sql`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${opts.userId ?? ''}, true)`.execute(trx);
      const ctx: TenantContext = { tenantId, userId: opts.userId ?? null, trx, ip: opts.ip ?? null };
      return tenantContextStorage.run(ctx, () => fn(trx));
    });
  }

  /** The current request's transaction. */
  db(): Transaction<Database> {
    return this.context().trx;
  }

  context(): TenantContext {
    const ctx = tenantContextStorage.getStore();
    if (!ctx) throw new Error('No tenant context: database access outside a tenant transaction');
    return ctx;
  }

  /** Pre-tenant lookups that must work before a context exists (login). */
  async resolveTenant(slug: string): Promise<{ id: string; status: string } | undefined> {
    const { rows } = await sql<{ id: string; status: string }>`select id, status from auth_resolve_tenant(${slug})`.execute(this.kysely);
    return rows[0];
  }

  async onApplicationShutdown(): Promise<void> {
    await this.kysely.destroy();
  }
}
