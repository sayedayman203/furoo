import { Injectable } from '@nestjs/common';
import type { LocRef, UserRef, VariantRef } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';

/** Batch loaders for the small reference objects every inventory DTO embeds. */
@Injectable()
export class RefsService {
  constructor(private readonly tenantDb: TenantDb) {}

  async locations(ids: Iterable<string>): Promise<Map<string, LocRef & { currency: string | null; isActive: boolean; timezone: string }>> {
    const list = [...new Set(ids)];
    if (!list.length) return new Map();
    const rows = await this.tenantDb
      .db()
      .selectFrom('locations')
      .select(['id', 'code', 'nameEn', 'nameAr', 'type', 'currency', 'isActive', 'timezone'])
      .where('id', 'in', list)
      .execute();
    return new Map(rows.map((r) => [r.id, r]));
  }

  async location(id: string) {
    const loc = (await this.locations([id])).get(id);
    if (!loc) throw AppError.notFound('Location');
    return loc;
  }

  async variants(ids: Iterable<string>): Promise<Map<string, VariantRef & { productId: string; isActive: boolean }>> {
    const list = [...new Set(ids)];
    if (!list.length) return new Map();
    const rows = await this.tenantDb
      .db()
      .selectFrom('productVariants as v')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .innerJoin('sizes as sz', 'sz.id', 'v.sizeId')
      .innerJoin('colours as c', 'c.id', 'v.colourId')
      .select([
        'v.id',
        'v.sku',
        'v.barcode',
        'v.productId',
        'v.isActive',
        'p.code as productCode',
        'p.nameEn',
        'p.nameAr',
        'sz.code as size',
        'c.nameEn as colourEn',
        'c.nameAr as colourAr',
        'c.hex as colourHex',
      ])
      .where('v.id', 'in', list)
      .execute();
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Throws when any id is not a variant of this tenant. */
  async requireVariants(ids: string[]) {
    const map = await this.variants(ids);
    const missing = ids.filter((id) => !map.has(id));
    if (missing.length) throw AppError.notFound(`Variant ${missing[0]}`);
    return map;
  }

  async users(ids: Iterable<string | null | undefined>): Promise<Map<string, UserRef>> {
    const list = [...new Set([...ids].filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await this.tenantDb.db().selectFrom('users').select(['id', 'fullName']).where('id', 'in', list).execute();
    return new Map(rows.map((r) => [r.id, r]));
  }

  static loc(l: LocRef): LocRef {
    return { id: l.id, code: l.code, nameEn: l.nameEn, nameAr: l.nameAr, type: l.type };
  }

  static variant(v: VariantRef): VariantRef {
    return {
      id: v.id,
      sku: v.sku,
      barcode: v.barcode,
      productCode: v.productCode,
      nameEn: v.nameEn,
      nameAr: v.nameAr,
      size: v.size,
      colourEn: v.colourEn,
      colourAr: v.colourAr,
      colourHex: v.colourHex,
    };
  }
}

/** "TR-000042" style document numbers from the tenant's gap-free counters. */
export function docNumber(prefix: string, n: bigint): string {
  return `${prefix}-${n.toString().padStart(6, '0')}`;
}
