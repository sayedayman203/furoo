import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES, type PlanFeature, type PlanLimitedResource } from '@mbr/shared';
import { sql } from 'kysely';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';

/**
 * Enforces the tenant's subscription plan (FR-SUB-02). Limits and features are
 * read from the database on each call, so an operator edit applies at once.
 */
@Injectable()
export class PlanService {
  constructor(private readonly tenantDb: TenantDb) {}

  async currentPlan() {
    return this.tenantDb
      .db()
      .selectFrom('tenants as t')
      .innerJoin('plans as p', 'p.id', 't.planId')
      .select([
        't.id as tenantId',
        't.slug',
        't.name as tenantName',
        'p.code',
        'p.nameEn',
        'p.nameAr',
        'p.maxBranches',
        'p.maxWarehouses',
        'p.maxUsers',
        'p.features',
      ])
      .executeTakeFirstOrThrow();
  }

  /**
   * Throws PLAN_LIMIT_REACHED (HTTP 402) if creating one more `resource` would
   * exceed the plan. Takes a transaction-scoped advisory lock first, so two
   * concurrent creations cannot both pass the check.
   */
  async assertCanAdd(resource: PlanLimitedResource): Promise<void> {
    const { tenantId, trx } = this.tenantDb.context();
    await sql`select pg_advisory_xact_lock(hashtext(${`plan-limit:${tenantId}:${resource}`}))`.execute(trx);

    const plan = await this.currentPlan();
    const limit = { branches: plan.maxBranches, warehouses: plan.maxWarehouses, users: plan.maxUsers }[resource];
    if (limit === null) return;

    const used = await this.count(resource);
    if (used >= limit) {
      throw new AppError(HttpStatus.PAYMENT_REQUIRED, ERROR_CODES.PLAN_LIMIT_REACHED, `Your plan allows ${limit} ${resource}. Upgrade to add more.`, {
        resource,
        limit,
        used,
        plan: plan.code,
      });
    }
  }

  async assertFeature(feature: PlanFeature): Promise<void> {
    const plan = await this.currentPlan();
    if (!plan.features.includes(feature)) {
      throw new AppError(HttpStatus.PAYMENT_REQUIRED, ERROR_CODES.PLAN_FEATURE_UNAVAILABLE, `"${feature}" is not included in your plan.`, {
        feature,
        plan: plan.code,
      });
    }
  }

  async usage(): Promise<Record<PlanLimitedResource, { used: number; limit: number | null }>> {
    const plan = await this.currentPlan();
    const [branches, warehouses, users] = await Promise.all([this.count('branches'), this.count('warehouses'), this.count('users')]);
    return {
      branches: { used: branches, limit: plan.maxBranches },
      warehouses: { used: warehouses, limit: plan.maxWarehouses },
      users: { used: users, limit: plan.maxUsers },
    };
  }

  private async count(resource: PlanLimitedResource): Promise<number> {
    const db = this.tenantDb.db();
    const row =
      resource === 'users'
        ? await db
            .selectFrom('users')
            .where('isActive', '=', true)
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .executeTakeFirstOrThrow()
        : await db
            .selectFrom('locations')
            .where('type', '=', resource === 'branches' ? 'branch' : 'warehouse')
            .where('isActive', '=', true)
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .executeTakeFirstOrThrow();
    return Number(row.n);
  }
}
