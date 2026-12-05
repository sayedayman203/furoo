import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { Public } from '../common/public.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PlatformDb } from '../database/platform-db.service';
import {
  planSchema,
  provisionTenantSchema,
  updatePlanSchema,
  updateTenantSchema,
  type PlanInput,
  type ProvisionTenantInput,
  type UpdatePlanInput,
  type UpdateTenantInput,
} from './platform.schemas';
import { PlatformTokenGuard } from './platform-token.guard';
import { ProvisioningService } from './provisioning.service';

/**
 * Operator API (SRS 2.3 "platform operator"): plans and tenants. Returns tenant
 * metadata and usage counts only - never a tenant's business data.
 */
@Controller('platform')
@Public()
@UseGuards(PlatformTokenGuard)
export class PlatformController {
  constructor(
    private readonly platformDb: PlatformDb,
    private readonly provisioning: ProvisioningService,
  ) {}

  @Get('plans')
  plans() {
    return this.platformDb.kysely.selectFrom('plans').selectAll().orderBy('sortOrder').execute();
  }

  @Post('plans')
  createPlan(@Body(new ZodValidationPipe(planSchema)) body: PlanInput) {
    return this.platformDb.kysely.insertInto('plans').values(body).returningAll().executeTakeFirstOrThrow();
  }

  /** Limits, features and price change at runtime; enforcement reads them live. */
  @Patch('plans/:id')
  async updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updatePlanSchema)) body: UpdatePlanInput) {
    const row = await this.platformDb.kysely.updateTable('plans').set(body).where('id', '=', id).returningAll().executeTakeFirst();
    if (!row) throw AppError.notFound('Plan');
    return row;
  }

  @Get('tenants')
  tenants() {
    return this.platformDb.kysely
      .selectFrom('tenants as t')
      .innerJoin('plans as p', 'p.id', 't.planId')
      .select((eb) => [
        't.id',
        't.slug',
        't.name',
        't.status',
        't.createdAt',
        'p.code as planCode',
        eb
          .selectFrom('locations as l')
          .whereRef('l.tenantId', '=', 't.id')
          .where('l.type', '=', 'branch')
          .select((e) => e.fn.countAll<string>().as('n'))
          .as('branches'),
        eb
          .selectFrom('users as u')
          .whereRef('u.tenantId', '=', 't.id')
          .select((e) => e.fn.countAll<string>().as('n'))
          .as('users'),
      ])
      .orderBy('t.createdAt', 'desc')
      .execute();
  }

  @Post('tenants')
  provision(@Body(new ZodValidationPipe(provisionTenantSchema)) body: ProvisionTenantInput) {
    return this.provisioning.provision(body);
  }

  @Patch('tenants/:id')
  async updateTenant(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateTenantSchema)) body: UpdateTenantInput) {
    const db = this.platformDb.kysely;
    let planId: string | undefined;
    if (body.planCode) {
      const plan = await db.selectFrom('plans').select('id').where('code', '=', body.planCode).executeTakeFirst();
      if (!plan) throw AppError.notFound('Plan');
      planId = plan.id;
    }
    const row = await db
      .updateTable('tenants')
      .set({ ...(planId && { planId }), ...(body.status && { status: body.status }), ...(body.name && { name: body.name }) })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw AppError.notFound('Tenant');
    return row;
  }
}
