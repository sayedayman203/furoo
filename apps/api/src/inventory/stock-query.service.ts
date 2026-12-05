import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  fromMinor,
  listQuerySchema,
  MOVEMENT_REASONS,
  toMinor,
  type LabelsDto,
  type LabelsQuery,
  type LowStockRowDto,
  type MovementDto,
  type MovementReason,
  type Paginated,
  type SlowMovingRowDto,
  type StockQuery,
  type StockRowDto,
  type VariantRef,
} from '@mbr/shared';
import type { PermissionCode } from '@mbr/shared';
import { z } from 'zod';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { RefsService } from './refs.service';
import { scopeOf } from './scope';

export const movementQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  variantId: z.uuid().optional(),
  reason: z.enum(MOVEMENT_REASONS).optional(),
  refId: z.uuid().optional(),
});
export type MovementQuery = z.infer<typeof movementQuerySchema>;

export const reportQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type ReportQuery = z.infer<typeof reportQuerySchema>;

export interface LocationStockSummary {
  location: { id: string; code: string; nameEn: string; nameAr: string; type: 'branch' | 'warehouse' };
  onHand: number;
  reserved: number;
  available: number;
  inTransitIn: number;
  inTransitOut: number;
  variants: number;
  lowStock: number;
}

/** Read side of the ledger: stock screen, movements, stock-health reports, labels. */
@Injectable()
export class StockQueryService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly refs: RefsService,
    private readonly settings: SettingsService,
  ) {}

  private scope(perms: PermissionCode[] = ['inventory.view']): 'all' | string[] {
    return scopeOf(this.access, perms);
  }

  /** `perms`: the dashboard (M4) reuses the stock-health reports under `reports.view`. */
  private narrow(locationId: string | undefined, perms?: PermissionCode[]): 'all' | string[] {
    const scope = this.scope(perms);
    if (!locationId) return scope;
    if (scope !== 'all' && !scope.includes(locationId)) return [];
    return [locationId];
  }

  /** FR-INV-03: on hand, reserved, available (+ in transit towards the location). */
  async stock(q: StockQuery): Promise<Paginated<StockRowDto>> {
    const locs = this.narrow(q.locationId);
    if (locs !== 'all' && !locs.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    let base = this.tenantDb
      .db()
      .selectFrom('stockLevels as sl')
      .innerJoin('productVariants as v', 'v.id', 'sl.variantId')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .innerJoin('locations as l', 'l.id', 'sl.locationId');
    if (locs !== 'all') base = base.where('sl.locationId', 'in', locs);
    if (q.productId) base = base.where('v.productId', '=', q.productId);
    if (q.onlyAvailableBelow !== undefined) base = base.where(sql<boolean>`sl.on_hand - sl.reserved < ${q.onlyAvailableBelow}`);
    if (q.search) {
      const s = `%${q.search}%`;
      base = base.where((eb) =>
        eb.or([
          eb('v.sku', 'ilike', s),
          eb('v.barcode', 'like', s),
          eb('p.nameEn', 'ilike', s),
          eb('p.nameAr', 'ilike', s),
          eb('p.code', 'ilike', s),
        ]),
      );
    }
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select(['sl.locationId', 'sl.variantId', 'sl.onHand', 'sl.reserved'])
        .orderBy('l.code')
        .orderBy('p.code')
        .orderBy('v.sku')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const items = await this.rows(rows);
    const transit = await this.inTransitTo(rows);
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: items.map((r) => ({ ...r, available: r.onHand - r.reserved, inTransitIn: transit.get(`${r.location.id}:${r.variant.id}`) ?? 0 })),
    };
  }

  /** Catalogue lookup for document lines (purchase orders, stock-in, counts): items need not be stocked yet. */
  async findVariants(search: string): Promise<VariantRef[]> {
    const s = `%${search.trim()}%`;
    if (search.trim().length < 2) return [];
    const ids = await this.tenantDb
      .db()
      .selectFrom('productVariants as v')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .select('v.id')
      .where('v.isActive', '=', true)
      .where((eb) =>
        eb.or([
          eb('v.sku', 'ilike', s),
          eb('v.barcode', 'like', s),
          eb('p.nameEn', 'ilike', s),
          eb('p.nameAr', 'ilike', s),
          eb('p.code', 'ilike', s),
        ]),
      )
      .orderBy('v.sku')
      .limit(15)
      .execute();
    const refs = await this.refs.variants(ids.map((r) => r.id));
    return ids.map((r) => {
      const { productId: _p, isActive: _a, ...ref } = refs.get(r.id)!;
      return ref;
    });
  }

  /** One line per location: the warehouse keeper's / owner's overview. */
  async summary(): Promise<LocationStockSummary[]> {
    const scope = this.scope();
    if (scope !== 'all' && !scope.length) return [];
    const s = await this.settings.get();
    const threshold = s.inventory.lowStockThreshold;
    const db = this.tenantDb.db();
    let levels = db
      .selectFrom('stockLevels')
      .select([
        'locationId',
        sql<string>`sum(on_hand)`.as('onHand'),
        sql<string>`sum(reserved)`.as('reserved'),
        sql<string>`count(*) filter (where on_hand <> 0)`.as('variants'),
        sql<string>`count(*) filter (where on_hand - reserved <= ${threshold})`.as('lowStock'),
      ])
      .groupBy('locationId');
    if (scope !== 'all') levels = levels.where('locationId', 'in', scope);
    const transit = await db
      .selectFrom('transferLines as tl')
      .innerJoin('transfers as t', 't.id', 'tl.transferId')
      .select(['t.sourceLocationId', 't.destinationLocationId', sql<string>`sum(greatest(tl.qty_dispatched - tl.qty_received, 0))`.as('qty')])
      .where('t.status', 'in', ['in_transit', 'partially_received'])
      .groupBy(['t.sourceLocationId', 't.destinationLocationId'])
      .execute();
    const rows = await levels.execute();
    let locQuery = db.selectFrom('locations').select(['id', 'code', 'nameEn', 'nameAr', 'type']).where('isActive', '=', true);
    if (scope !== 'all') locQuery = locQuery.where('id', 'in', scope);
    const locs = await locQuery.orderBy('type', 'desc').orderBy('code').execute();
    const byLoc = new Map(rows.map((r) => [r.locationId, r]));
    return locs.map((l) => {
      const r = byLoc.get(l.id);
      const onHand = Number(r?.onHand ?? 0);
      const reserved = Number(r?.reserved ?? 0);
      return {
        location: l,
        onHand,
        reserved,
        available: onHand - reserved,
        inTransitIn: transit.filter((t) => t.destinationLocationId === l.id).reduce((s2, t) => s2 + Number(t.qty), 0),
        inTransitOut: transit.filter((t) => t.sourceLocationId === l.id).reduce((s2, t) => s2 + Number(t.qty), 0),
        variants: Number(r?.variants ?? 0),
        lowStock: Number(r?.lowStock ?? 0),
      };
    });
  }

  /** FR-INV-02: the ledger itself, newest first. */
  async movements(q: MovementQuery): Promise<Paginated<MovementDto>> {
    const locs = this.narrow(q.locationId);
    if (locs !== 'all' && !locs.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    let base = this.tenantDb.db().selectFrom('stockMovements as m');
    if (locs !== 'all') base = base.where('m.locationId', 'in', locs);
    if (q.variantId) base = base.where('m.variantId', '=', q.variantId);
    if (q.reason) base = base.where('m.reason', '=', q.reason);
    if (q.refId) base = base.where('m.refId', '=', q.refId);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .selectAll('m')
        .orderBy('m.id', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const [l, v, u] = await Promise.all([
      this.refs.locations(rows.map((r) => r.locationId)),
      this.refs.variants(rows.map((r) => r.variantId)),
      this.refs.users(rows.map((r) => r.userId)),
    ]);
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: String(r.id),
        location: RefsService.loc(l.get(r.locationId)!),
        variant: RefsService.variant(v.get(r.variantId)!),
        qty: r.qty,
        bucket: r.bucket,
        reason: r.reason as MovementReason,
        refType: r.refType,
        refId: r.refId,
        user: r.userId ? (u.get(r.userId) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  /** FR-REP-03: close to running out or out of stock (available <= threshold). */
  async lowStock(q: ReportQuery, perms?: PermissionCode[]): Promise<Paginated<LowStockRowDto> & { threshold: number }> {
    const s = await this.settings.get();
    const threshold = s.inventory.lowStockThreshold;
    const locs = this.narrow(q.locationId, perms);
    if (locs !== 'all' && !locs.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize, threshold };
    let base = this.tenantDb
      .db()
      .selectFrom('stockLevels as sl')
      .innerJoin('productVariants as v', 'v.id', 'sl.variantId')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .where('v.isActive', '=', true)
      .where('p.isActive', '=', true)
      .where(sql<boolean>`sl.on_hand - sl.reserved <= ${threshold}`);
    if (locs !== 'all') base = base.where('sl.locationId', 'in', locs);
    if (q.search)
      base = base.where((eb) =>
        eb.or([eb('v.sku', 'ilike', `%${q.search}%`), eb('p.nameEn', 'ilike', `%${q.search}%`), eb('p.nameAr', 'ilike', `%${q.search}%`)]),
      );
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select(['sl.locationId', 'sl.variantId', 'sl.onHand', 'sl.reserved'])
        .orderBy(sql`sl.on_hand - sl.reserved`)
        .orderBy('v.sku')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const items = (await this.rows(rows)).map((r) => ({ ...r, available: r.onHand - r.reserved }));
    return { items, total: Number(total), page: q.page, pageSize: q.pageSize, threshold };
  }

  /** FR-REP-03: stock with no sale at that location for `slowMovingDays`. */
  async slowMoving(q: ReportQuery, perms?: PermissionCode[]): Promise<Paginated<SlowMovingRowDto> & { days: number }> {
    const s = await this.settings.get();
    const days = s.inventory.slowMovingDays;
    const locs = this.narrow(q.locationId, perms);
    if (locs !== 'all' && !locs.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize, days };
    const cutoff = new Date(Date.now() - days * 86_400_000);
    let base = this.tenantDb
      .db()
      .selectFrom('stockLevels as sl')
      .innerJoin('locations as l', 'l.id', 'sl.locationId')
      .leftJoinLateral(
        (eb) =>
          eb
            .selectFrom('stockMovements as m')
            .select(sql<Date>`max(m.created_at)`.as('lastSoldAt'))
            .whereRef('m.locationId', '=', 'sl.locationId')
            .whereRef('m.variantId', '=', 'sl.variantId')
            .where('m.reason', '=', 'sale')
            .where('m.qty', '<', 0)
            .as('ls'),
        (j) => j.onTrue(),
      )
      .where('sl.onHand', '>', 0)
      .where('l.type', '=', 'branch')
      .where((eb) => eb.or([eb('ls.lastSoldAt', 'is', null), eb('ls.lastSoldAt', '<', cutoff)]));
    if (locs !== 'all') base = base.where('sl.locationId', 'in', locs);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select(['sl.locationId', 'sl.variantId', 'sl.onHand', 'sl.reserved', 'ls.lastSoldAt'])
        .orderBy(sql`ls.last_sold_at asc nulls first`)
        .orderBy('sl.onHand', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const base2 = await this.rows(rows);
    const now = Date.now();
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      days,
      items: base2.map((r, i) => {
        const last = rows[i]!.lastSoldAt ? new Date(rows[i]!.lastSoldAt!) : null;
        return {
          location: r.location,
          variant: r.variant,
          onHand: r.onHand,
          lastSoldAt: last?.toISOString() ?? null,
          daysSinceSale: last ? Math.floor((now - last.getTime()) / 86_400_000) : null,
        };
      }),
    };
  }

  /** Label data for a set of variants or a document's lines, priced in the location's currency. */
  async labels(q: LabelsQuery): Promise<LabelsDto> {
    this.access.assertAt(q.locationId, 'inventory.view', 'purchases.manage', 'transfers.dispatch');
    const loc = await this.refs.location(q.locationId);
    const db = this.tenantDb.db();
    let wanted: { variantId: string; qty: number }[] = [];
    if (q.variantIds)
      // "id" or "id:copies", comma separated.
      wanted = q.variantIds
        .split(',')
        .filter(Boolean)
        .map((part) => {
          const [variantId, n] = part.trim().split(':');
          return { variantId: variantId!, qty: Math.min(Math.max(Number(n) || 1, 1), 500) };
        });
    else if (q.receiptId)
      wanted = await db
        .selectFrom('goodsReceiptLines')
        .select(['variantId', 'qty'])
        .where('receiptId', '=', q.receiptId)
        .where('qty', '>', 0)
        .orderBy('lineNo')
        .execute();
    else if (q.transferId) {
      const rows = await db
        .selectFrom('transferLines')
        .select(['variantId', 'qtyDispatched', 'qtyRequested'])
        .where('transferId', '=', q.transferId)
        .orderBy('lineNo')
        .execute();
      wanted = rows.map((r) => ({ variantId: r.variantId, qty: r.qtyDispatched || r.qtyRequested }));
    }
    if (wanted.length > 500) throw AppError.conflict('Too many labels in one batch (max 500 lines)');
    const variants = await this.refs.requireVariants(wanted.map((w) => w.variantId));
    const currency = loc.currency;
    const prices = currency
      ? await db
          .selectFrom('variantPrices as vp')
          .innerJoin('priceLists as pl', 'pl.id', 'vp.priceListId')
          .select(['vp.variantId', 'vp.price'])
          .where('pl.currency', '=', currency)
          .where(
            'vp.variantId',
            'in',
            wanted.map((w) => w.variantId),
          )
          .execute()
      : [];
    const priceBy = new Map(prices.map((p) => [p.variantId, p.price]));
    const s = await this.settings.get();
    return {
      settings: s.labels,
      items: wanted.map((w) => {
        const v = variants.get(w.variantId)!;
        const price = priceBy.get(w.variantId);
        return {
          productName: v.nameEn,
          productNameAr: v.nameAr,
          size: v.size,
          colour: v.colourEn,
          colourAr: v.colourAr,
          price: price && currency ? `${fromMinor(toMinor(price, currency), currency)} ${currency}` : null,
          barcode: v.barcode,
          sku: v.sku,
          copies: w.qty,
        };
      }),
    };
  }

  private async rows(rows: { locationId: string; variantId: string; onHand: number; reserved: number }[]) {
    const [l, v] = await Promise.all([this.refs.locations(rows.map((r) => r.locationId)), this.refs.variants(rows.map((r) => r.variantId))]);
    return rows.map((r) => ({
      location: RefsService.loc(l.get(r.locationId)!),
      variant: RefsService.variant(v.get(r.variantId)!),
      onHand: r.onHand,
      reserved: r.reserved,
    }));
  }

  private async inTransitTo(rows: { locationId: string; variantId: string }[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!rows.length) return out;
    const res = await this.tenantDb
      .db()
      .selectFrom('transferLines as tl')
      .innerJoin('transfers as t', 't.id', 'tl.transferId')
      .select(['t.destinationLocationId', 'tl.variantId', sql<string>`sum(greatest(tl.qty_dispatched - tl.qty_received, 0))`.as('qty')])
      .where('t.status', 'in', ['in_transit', 'partially_received'])
      .where('t.destinationLocationId', 'in', [...new Set(rows.map((r) => r.locationId))])
      .where('tl.variantId', 'in', [...new Set(rows.map((r) => r.variantId))])
      .groupBy(['t.destinationLocationId', 'tl.variantId'])
      .execute();
    for (const r of res) out.set(`${r.destinationLocationId}:${r.variantId}`, Number(r.qty));
    return out;
  }
}
