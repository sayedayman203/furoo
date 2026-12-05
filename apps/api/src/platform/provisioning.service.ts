import { Injectable } from '@nestjs/common';
import { DEFAULT_TENANT_SETTINGS, PERMISSION_CODES } from '@mbr/shared';
import type { Kysely } from 'kysely';
import { AppError } from '../common/app-error';
import type { Database } from '../database/schema';
import { PlatformDb } from '../database/platform-db.service';
import { hashPassword } from '../auth/password';
import type { ProvisionTenantInput } from './platform.schemas';

export interface ProvisionedTenant {
  tenantId: string;
  ownerUserId: string;
  ownerRoleId: string;
}

/**
 * Creates a company: tenant row, default settings, the protected Owner role
 * (full catalogue), the owner user and one price list per currency - atomically.
 */
@Injectable()
export class ProvisioningService {
  constructor(private readonly platformDb: PlatformDb) {}

  provision(input: ProvisionTenantInput): Promise<ProvisionedTenant> {
    return provisionTenant(this.platformDb.kysely, input);
  }
}

export async function provisionTenant(db: Kysely<Database>, input: ProvisionTenantInput): Promise<ProvisionedTenant> {
  const passwordHash = await hashPassword(input.owner.password);
  return db.transaction().execute(async (trx) => {
    const plan = await trx.selectFrom('plans').select('id').where('code', '=', input.planCode).where('isActive', '=', true).executeTakeFirst();
    if (!plan) throw AppError.notFound('Plan');

    const { id: tenantId } = await trx
      .insertInto('tenants')
      .values({ slug: input.slug, name: input.name, planId: plan.id })
      .returning('id')
      .executeTakeFirstOrThrow();

    await trx
      .insertInto('tenantSettings')
      .values({ tenantId, settings: JSON.stringify({ ...DEFAULT_TENANT_SETTINGS, defaultLocale: input.owner.locale }) })
      .execute();

    const { id: ownerRoleId } = await trx
      .insertInto('roles')
      .values({ tenantId, name: 'Owner', description: 'Full access. Protected system role.', isSystem: true })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('rolePermissions')
      .values(PERMISSION_CODES.map((permissionCode) => ({ tenantId, roleId: ownerRoleId, permissionCode })))
      .execute();

    const { id: ownerUserId } = await trx
      .insertInto('users')
      .values({ tenantId, email: input.owner.email, fullName: input.owner.fullName, locale: input.owner.locale, passwordHash, isOwner: true })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.insertInto('roleAssignments').values({ tenantId, userId: ownerUserId, roleId: ownerRoleId, allLocations: true }).execute();

    await trx
      .insertInto('priceLists')
      .values(input.currencies.map((currency) => ({ tenantId, currency, name: `${currency} prices` })))
      .execute();

    return { tenantId, ownerUserId, ownerRoleId };
  });
}
