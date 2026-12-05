import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { fromMinor, toMinor, type PosCatalogDelta } from '@mbr/shared';
import { TenantDb } from '../database/tenant-db.service';
import { DevicesService } from './devices.service';

export const catalogQuerySchema = z.object({ since: z.iso.datetime({ offset: true }).optional() });
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

/**
 * Commits that started before our snapshot but finished after it carry an
 * `updated_at` slightly older than the cursor. Re-sending a short overlap is
 * harmless (the till upserts by variant id) and closes that gap.
 */
const CURSOR_OVERLAP_SECONDS = 120;

/**
 * What a till caches for offline selling (SRS FR-OFF-01): every variant with
 * its price in the BRANCH's currency and the branch's on-hand stock. First call
 * returns everything; later calls pass `since` and get only changed rows.
 */
@Injectable()
export class PosCatalogService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly devices: DevicesService,
  ) {}

  async delta(deviceId: string, q: CatalogQuery): Promise<PosCatalogDelta> {
    const device = await this.devices.requireOperable(deviceId);
    const db = this.tenantDb.db();
    const currency = device.currency ?? '';
    const { rows } = await sql<{ cursor: Date }>`select now() - make_interval(secs => ${CURSOR_OVERLAP_SECONDS}) as cursor`.execute(db);
    const cursor = rows[0]!.cursor;

    let query = db
      .selectFrom('productVariants as v')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .innerJoin('sizes as sz', 'sz.id', 'v.sizeId')
      .innerJoin('colours as c', 'c.id', 'v.colourId')
      .leftJoin('priceLists as pl', (j) => j.on('pl.currency', '=', currency))
      .leftJoin('variantPrices as vp', (j) => j.onRef('vp.variantId', '=', 'v.id').onRef('vp.priceListId', '=', 'pl.id'))
      .leftJoin('stockLevels as sl', (j) => j.onRef('sl.variantId', '=', 'v.id').on('sl.locationId', '=', device.locationId))
      .select([
        'v.id as variantId',
        'p.id as productId',
        'p.code as productCode',
        'v.sku',
        'v.barcode',
        'p.nameEn',
        'p.nameAr',
        'sz.code as size',
        'sz.sortOrder as sizeOrder',
        'c.code as colourCode',
        'c.nameEn as colourEn',
        'c.nameAr as colourAr',
        'c.hex as colourHex',
        'vp.price',
        'p.maxDiscountPct',
        'p.isReturnable',
        'p.isExchangeable',
        sql<boolean>`v.is_active and p.is_active`.as('isActive'),
        sql<number>`coalesce(sl.on_hand, 0)`.as('onHand'),
        sql<number>`coalesce(sl.reserved, 0)`.as('reserved'),
      ]);

    if (q.since) {
      const since = q.since;
      query = query.where(
        sql<boolean>`greatest(p.updated_at, v.updated_at, coalesce(vp.updated_at, 'epoch'), coalesce(sl.updated_at, 'epoch')) > ${since}::timestamptz`,
      );
    }

    const items = await query.orderBy('p.code').orderBy('c.code').orderBy('sz.sortOrder').execute();
    return {
      cursor: cursor.toISOString(),
      full: !q.since,
      items: items.map((i) => ({
        ...i,
        maxDiscountPct: Number(i.maxDiscountPct),
        price: i.price === null ? null : fromMinor(toMinor(i.price, currency), currency),
        onHand: Number(i.onHand),
        reserved: Number(i.reserved),
      })),
    };
  }
}
