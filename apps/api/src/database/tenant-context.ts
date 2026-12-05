import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from 'kysely';
import type { AccessGrants } from '../rbac/access-grants';
import type { Database } from './schema';

/**
 * Everything bound to the current tenant request. Created by `TenantDb.run`,
 * which opens a transaction and sets `app.tenant_id` / `app.user_id` with
 * `set_config(..., is_local => true)`, so the values die with the transaction
 * and can never leak to the next request that reuses the pooled connection.
 */
export interface TenantContext {
  tenantId: string;
  userId: string | null;
  trx: Transaction<Database>;
  ip: string | null;
  /** Set by TenantRequestInterceptor once the user's grants are loaded. */
  grants?: AccessGrants;
}

export const tenantContextStorage = new AsyncLocalStorage<TenantContext>();
