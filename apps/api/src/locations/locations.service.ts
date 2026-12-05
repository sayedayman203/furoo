import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { LOCATION_TYPES, listQuerySchema, type CreateLocationInput, type LocationDto, type UpdateLocationInput } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import type { Location } from '../database/schema';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../rbac/access.service';
import { PlanService } from '../tenancy/plan.service';

export const locationQuerySchema = listQuerySchema.extend({
  type: z.enum(LOCATION_TYPES).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type LocationQuery = z.infer<typeof locationQuerySchema>;

@Injectable()
export class LocationsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly plans: PlanService,
  ) {}

  /** Lists only the locations the caller's `locations.view` grant covers (FR-RBAC-04). */
  async list(q: LocationQuery) {
    const scope = this.access.current().locationsFor('locations.view');
    let base = this.tenantDb.db().selectFrom('locations');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('id', 'in', scope);
    }
    if (q.type) base = base.where('type', '=', q.type);
    if (q.search) {
      const term = `%${q.search}%`;
      base = base.where((eb) =>
        eb.or([eb('nameEn', 'ilike', term), eb('nameAr', 'ilike', term), eb('code', 'ilike', term), eb('city', 'ilike', term)]),
      );
    }
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .selectAll()
        .orderBy('type')
        .orderBy('code')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: rows.map(toDto), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<LocationDto> {
    const row = await this.tenantDb.db().selectFrom('locations').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw AppError.notFound('Location');
    return toDto(row);
  }

  async create(input: CreateLocationInput): Promise<LocationDto> {
    await this.plans.assertCanAdd(input.type === 'branch' ? 'branches' : 'warehouses');
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('locations')
      .values({
        tenantId,
        type: input.type,
        code: input.code,
        nameEn: input.nameEn,
        nameAr: input.nameAr,
        currency: input.type === 'branch' ? input.currency : null,
        city: input.city ?? null,
        address: input.address ?? null,
        phone: input.phone ?? null,
        ...(input.timezone ? { timezone: input.timezone } : {}),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const dto = toDto(row);
    await this.audit.record({ action: 'location.create', entityType: 'location', entityId: row.id, locationId: row.id, after: dto });
    return dto;
  }

  async update(id: string, input: UpdateLocationInput): Promise<LocationDto> {
    const before = await this.get(id);
    if (input.isActive === true && !before.isActive) {
      await this.plans.assertCanAdd(before.type === 'branch' ? 'branches' : 'warehouses');
    }
    const row = await this.tenantDb.db().updateTable('locations').set(input).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    const after = toDto(row);
    await this.audit.record({ action: 'location.update', entityType: 'location', entityId: id, locationId: id, before, after });
    return after;
  }
}

function toDto(r: Location): LocationDto {
  return {
    id: r.id,
    type: r.type,
    code: r.code,
    nameEn: r.nameEn,
    nameAr: r.nameAr,
    currency: r.currency,
    city: r.city,
    address: r.address,
    phone: r.phone,
    timezone: r.timezone,
    isActive: r.isActive,
    createdAt: r.createdAt.toISOString(),
  };
}
