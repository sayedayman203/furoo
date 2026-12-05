import { Injectable } from '@nestjs/common';
import { createCategorySchema, createCollectionSchema, createColourSchema, createSeasonSchema, createSizeSchema } from '@mbr/shared';
import type { z } from 'zod';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';
import { PlanService } from '../tenancy/plan.service';

export type CreateSizeInput = z.infer<typeof createSizeSchema>;
export type CreateColourInput = z.infer<typeof createColourSchema>;
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type CreateSeasonInput = z.infer<typeof createSeasonSchema>;
export type CreateCollectionInput = z.infer<typeof createCollectionSchema>;

/** Tenant-defined building blocks of the catalogue: sizes, colours, categories, seasons, collections. */
@Injectable()
export class AttributesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
    private readonly plans: PlanService,
  ) {}

  sizes() {
    return this.tenantDb.db().selectFrom('sizes').select(['id', 'code', 'sortOrder']).orderBy('sortOrder').orderBy('code').execute();
  }

  colours() {
    return this.tenantDb.db().selectFrom('colours').select(['id', 'code', 'nameEn', 'nameAr', 'hex']).orderBy('code').execute();
  }

  categories() {
    return this.tenantDb.db().selectFrom('categories').select(['id', 'nameEn', 'nameAr', 'parentId']).orderBy('nameEn').execute();
  }

  async seasons() {
    return this.tenantDb.db().selectFrom('seasons').select(['id', 'code', 'nameEn', 'nameAr']).orderBy('createdAt', 'desc').execute();
  }

  async collections() {
    return this.tenantDb.db().selectFrom('collections').select(['id', 'code', 'nameEn', 'nameAr', 'seasonId']).orderBy('createdAt', 'desc').execute();
  }

  async createSize(input: CreateSizeInput) {
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('sizes')
      .values({ tenantId, ...input })
      .returning(['id', 'code', 'sortOrder'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'size.create', entityType: 'size', entityId: row.id, after: row });
    return row;
  }

  async createColour(input: CreateColourInput) {
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('colours')
      .values({ tenantId, ...input, hex: input.hex ?? null })
      .returning(['id', 'code', 'nameEn', 'nameAr', 'hex'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'colour.create', entityType: 'colour', entityId: row.id, after: row });
    return row;
  }

  async createCategory(input: CreateCategoryInput) {
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('categories')
      .values({ tenantId, ...input, parentId: input.parentId ?? null })
      .returning(['id', 'nameEn', 'nameAr', 'parentId'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'category.create', entityType: 'category', entityId: row.id, after: row });
    return row;
  }

  async createSeason(input: CreateSeasonInput) {
    await this.plans.assertFeature('seasons');
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('seasons')
      .values({ tenantId, ...input })
      .returning(['id', 'code', 'nameEn', 'nameAr'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'season.create', entityType: 'season', entityId: row.id, after: row });
    return row;
  }

  async createCollection(input: CreateCollectionInput) {
    await this.plans.assertFeature('collections');
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('collections')
      .values({ tenantId, ...input, seasonId: input.seasonId ?? null })
      .returning(['id', 'code', 'nameEn', 'nameAr', 'seasonId'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'collection.create', entityType: 'collection', entityId: row.id, after: row });
    return row;
  }
}
