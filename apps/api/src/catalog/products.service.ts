import { Injectable } from '@nestjs/common';
import {
  listQuerySchema,
  type CreateProductInput,
  type GenerateVariantsInput,
  type Paginated,
  type ProductDto,
  type UpdateProductInput,
  type UpdateVariantInput,
  type VariantDto,
} from '@mbr/shared';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';
import { CountersService } from '../tenancy/counters.service';
import { PlanService } from '../tenancy/plan.service';
import { internalEan13 } from './barcode';

export const productQuerySchema = listQuerySchema.extend({
  categoryId: z.uuid().optional(),
  barcode: z.string().trim().max(32).optional(),
});
export type ProductQuery = z.infer<typeof productQuerySchema>;

@Injectable()
export class ProductsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
    private readonly counters: CountersService,
    private readonly plans: PlanService,
  ) {}

  async list(q: ProductQuery): Promise<Paginated<ProductDto>> {
    const db = this.tenantDb.db();
    let base = db.selectFrom('products as p').leftJoin('categories as c', 'c.id', 'p.categoryId');
    if (q.categoryId) base = base.where('p.categoryId', '=', q.categoryId);
    if (q.search) {
      const term = `%${q.search}%`;
      base = base.where((eb) => eb.or([eb('p.nameEn', 'ilike', term), eb('p.nameAr', 'ilike', term), eb('p.code', 'ilike', term)]));
    }
    if (q.barcode) {
      const barcode = q.barcode;
      base = base.where((eb) =>
        eb.exists(eb.selectFrom('productVariants as v').whereRef('v.productId', '=', 'p.id').where('v.barcode', '=', barcode).select('v.id')),
      );
    }

    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .selectAll('p')
        .select((eb) => [
          'c.nameEn as categoryNameEn',
          'c.nameAr as categoryNameAr',
          eb
            .selectFrom('productVariants as v')
            .whereRef('v.productId', '=', 'p.id')
            .select((e) => e.fn.countAll<string>().as('n'))
            .as('variantCount'),
        ])
        .orderBy('p.createdAt', 'desc')
        .orderBy('p.code')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);

    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        nameEn: r.nameEn,
        nameAr: r.nameAr,
        description: r.description,
        category: r.categoryId ? { id: r.categoryId, nameEn: r.categoryNameEn ?? '', nameAr: r.categoryNameAr ?? '' } : null,
        seasonId: r.seasonId,
        collectionId: r.collectionId,
        maxDiscountPct: Number(r.maxDiscountPct),
        isReturnable: r.isReturnable,
        isExchangeable: r.isExchangeable,
        isActive: r.isActive,
        variantCount: Number(r.variantCount ?? 0),
      })),
    };
  }

  async get(id: string): Promise<ProductDto> {
    const db = this.tenantDb.db();
    const p = await db
      .selectFrom('products as p')
      .leftJoin('categories as c', 'c.id', 'p.categoryId')
      .selectAll('p')
      .select(['c.nameEn as categoryNameEn', 'c.nameAr as categoryNameAr'])
      .where('p.id', '=', id)
      .executeTakeFirst();
    if (!p) throw AppError.notFound('Product');

    const variants = await this.variantsOf(id);
    return {
      id: p.id,
      code: p.code,
      nameEn: p.nameEn,
      nameAr: p.nameAr,
      description: p.description,
      category: p.categoryId ? { id: p.categoryId, nameEn: p.categoryNameEn ?? '', nameAr: p.categoryNameAr ?? '' } : null,
      seasonId: p.seasonId,
      collectionId: p.collectionId,
      maxDiscountPct: Number(p.maxDiscountPct),
      isReturnable: p.isReturnable,
      isExchangeable: p.isExchangeable,
      isActive: p.isActive,
      variantCount: variants.length,
      variants,
    };
  }

  async create(input: CreateProductInput): Promise<ProductDto> {
    await this.assertBrandFeatures(input);
    const { tenantId, trx } = this.tenantDb.context();
    const { id } = await trx
      .insertInto('products')
      .values({
        tenantId,
        code: input.code,
        nameEn: input.nameEn,
        nameAr: input.nameAr,
        description: input.description ?? null,
        categoryId: input.categoryId ?? null,
        seasonId: input.seasonId ?? null,
        collectionId: input.collectionId ?? null,
        maxDiscountPct: input.maxDiscountPct,
        isReturnable: input.isReturnable,
        isExchangeable: input.isExchangeable,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const created = await this.get(id);
    await this.audit.record({ action: 'product.create', entityType: 'product', entityId: id, after: productSnapshot(created) });
    return created;
  }

  async update(id: string, input: UpdateProductInput): Promise<ProductDto> {
    await this.assertBrandFeatures(input);
    const before = await this.get(id);
    await this.tenantDb.db().updateTable('products').set(input).where('id', '=', id).execute();
    const after = await this.get(id);
    await this.audit.record({
      action: 'product.update',
      entityType: 'product',
      entityId: id,
      before: productSnapshot(before),
      after: productSnapshot(after),
    });
    return after;
  }

  /**
   * Creates the missing size x colour combinations (FR-CAT-02). Existing variants
   * are left untouched, so the matrix can be extended when a new size arrives.
   */
  async generateVariants(productId: string, input: GenerateVariantsInput): Promise<ProductDto> {
    const { tenantId, trx } = this.tenantDb.context();
    const product = await trx.selectFrom('products').select(['id', 'code']).where('id', '=', productId).executeTakeFirst();
    if (!product) throw AppError.notFound('Product');

    const [sizes, colours, existing] = await Promise.all([
      trx.selectFrom('sizes').select(['id', 'code']).where('id', 'in', input.sizeIds).execute(),
      trx.selectFrom('colours').select(['id', 'code']).where('id', 'in', input.colourIds).execute(),
      trx.selectFrom('productVariants').select(['sizeId', 'colourId']).where('productId', '=', productId).execute(),
    ]);
    if (sizes.length !== new Set(input.sizeIds).size) throw AppError.notFound('Size');
    if (colours.length !== new Set(input.colourIds).size) throw AppError.notFound('Colour');

    const have = new Set(existing.map((e) => `${e.sizeId}:${e.colourId}`));
    const missing = colours.flatMap((c) => sizes.filter((s) => !have.has(`${s.id}:${c.id}`)).map((s) => ({ size: s, colour: c })));

    if (missing.length) {
      const first = await this.counters.next('barcode', missing.length);
      await trx
        .insertInto('productVariants')
        .values(
          missing.map(({ size, colour }, i) => ({
            tenantId,
            productId,
            sizeId: size.id,
            colourId: colour.id,
            sku: `${product.code}-${colour.code}-${size.code}`.toUpperCase(),
            barcode: internalEan13(first + BigInt(i)),
          })),
        )
        .execute();
      await this.audit.record({
        action: 'product.variants.generate',
        entityType: 'product',
        entityId: productId,
        after: { created: missing.map(({ size, colour }) => `${colour.code}/${size.code}`) },
      });
    }
    return this.get(productId);
  }

  async updateVariant(variantId: string, input: UpdateVariantInput): Promise<VariantDto> {
    const db = this.tenantDb.db();
    const before = await db.selectFrom('productVariants').selectAll().where('id', '=', variantId).executeTakeFirst();
    if (!before) throw AppError.notFound('Variant');
    await db.updateTable('productVariants').set(input).where('id', '=', variantId).execute();
    await this.audit.record({
      action: 'variant.update',
      entityType: 'variant',
      entityId: variantId,
      before: { sku: before.sku, barcode: before.barcode, isActive: before.isActive },
      after: input,
    });
    const variant = (await this.variantsOf(before.productId)).find((v) => v.id === variantId);
    if (!variant) throw AppError.notFound('Variant');
    return variant;
  }

  private async variantsOf(productId: string): Promise<VariantDto[]> {
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('productVariants as v')
      .innerJoin('sizes as s', 's.id', 'v.sizeId')
      .innerJoin('colours as c', 'c.id', 'v.colourId')
      .select((eb) => [
        'v.id',
        'v.sku',
        'v.barcode',
        'v.isActive',
        's.id as sizeId',
        's.code as sizeCode',
        'c.id as colourId',
        'c.code as colourCode',
        'c.nameEn as colourNameEn',
        'c.nameAr as colourNameAr',
        'c.hex as colourHex',
        eb
          .selectFrom('variantPrices as vp')
          .innerJoin('priceLists as pl', 'pl.id', 'vp.priceListId')
          .whereRef('vp.variantId', '=', 'v.id')
          .select(sql<Record<string, string> | null>`jsonb_object_agg(pl.currency, trim_scale(vp.price)::text)`.as('p'))
          .as('prices'),
      ])
      .where('v.productId', '=', productId)
      .orderBy('c.code')
      .orderBy('s.sortOrder')
      .execute();

    return rows.map((r) => ({
      id: r.id,
      sku: r.sku,
      barcode: r.barcode,
      isActive: r.isActive,
      size: { id: r.sizeId, code: r.sizeCode },
      colour: { id: r.colourId, code: r.colourCode, nameEn: r.colourNameEn, nameAr: r.colourNameAr, hex: r.colourHex },
      prices: r.prices ?? {},
    }));
  }

  /** Seasons and collections are brand-tier features (FR-CAT-06). */
  private async assertBrandFeatures(input: { seasonId?: string | null; collectionId?: string | null }): Promise<void> {
    if (input.seasonId) await this.plans.assertFeature('seasons');
    if (input.collectionId) await this.plans.assertFeature('collections');
  }
}

function productSnapshot(p: ProductDto) {
  const { variants: _variants, variantCount: _count, ...rest } = p;
  return rest;
}
