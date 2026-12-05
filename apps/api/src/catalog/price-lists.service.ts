import { Injectable } from '@nestjs/common';
import type { createPriceListSchema, SetPricesInput } from '@mbr/shared';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';

/**
 * One price list per currency (FR-CAT-04): a variant has one price for every
 * branch that trades in that currency (FR-CAT-03). Prices are never converted.
 */
@Injectable()
export class PriceListsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.tenantDb
      .db()
      .selectFrom('priceLists as pl')
      .select((eb) => [
        'pl.id',
        'pl.currency',
        'pl.name',
        eb
          .selectFrom('variantPrices as vp')
          .whereRef('vp.priceListId', '=', 'pl.id')
          .select((e) => e.fn.countAll<string>().as('n'))
          .as('priceCount'),
      ])
      .orderBy('pl.currency')
      .execute()
      .then((rows) => rows.map((r) => ({ ...r, priceCount: Number(r.priceCount ?? 0) })));
  }

  async create(input: z.infer<typeof createPriceListSchema>) {
    const { tenantId, trx } = this.tenantDb.context();
    const row = await trx
      .insertInto('priceLists')
      .values({ tenantId, ...input })
      .returning(['id', 'currency', 'name'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'price_list.create', entityType: 'price_list', entityId: row.id, after: row });
    return row;
  }

  /** Upserts (or with `price: null`, removes) variant prices; one audit entry with before/after. */
  async setPrices(priceListId: string, input: SetPricesInput) {
    const { tenantId, trx } = this.tenantDb.context();
    const list = await trx.selectFrom('priceLists').select(['id', 'currency']).where('id', '=', priceListId).executeTakeFirst();
    if (!list) throw AppError.notFound('Price list');

    const variantIds = input.items.map((i) => i.variantId);
    const before = await trx
      .selectFrom('variantPrices')
      .select(['variantId', sql<string>`trim_scale(price)::text`.as('price')])
      .where('priceListId', '=', priceListId)
      .where('variantId', 'in', variantIds)
      .execute();

    const toUpsert = input.items.filter((i): i is { variantId: string; price: string } => i.price !== null);
    const toDelete = input.items.filter((i) => i.price === null).map((i) => i.variantId);

    if (toUpsert.length) {
      await trx
        .insertInto('variantPrices')
        .values(toUpsert.map((i) => ({ tenantId, priceListId, variantId: i.variantId, price: i.price })))
        .onConflict((oc) => oc.columns(['tenantId', 'priceListId', 'variantId']).doUpdateSet((eb) => ({ price: eb.ref('excluded.price') })))
        .execute();
    }
    if (toDelete.length) {
      await trx.deleteFrom('variantPrices').where('priceListId', '=', priceListId).where('variantId', 'in', toDelete).execute();
    }

    await this.audit.record({
      action: 'prices.update',
      entityType: 'price_list',
      entityId: priceListId,
      before: Object.fromEntries(before.map((b) => [b.variantId, b.price])),
      after: Object.fromEntries(input.items.map((i) => [i.variantId, i.price])),
    });
    return { updated: toUpsert.length, removed: toDelete.length, currency: list.currency };
  }
}
