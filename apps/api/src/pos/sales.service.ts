import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  checkAfterSales,
  checkDiscount,
  checkUnlinkedReturn,
  computeTotals,
  fromMinor,
  listQuerySchema,
  paymentsTotalMinor,
  SALE_KINDS,
  toMinor,
  type Paginated,
  type ReceiptData,
  type RuleViolation,
  type SaleDto,
  type SaleInput,
  type SaleLineDto,
  type TenantSettings,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { AlertsService } from './alerts.service';
import type { DeviceRow } from './devices.service';
import { EventOutcome } from './event-outcome';
import { ShiftsService } from './shifts.service';
import { StockService } from './stock.service';

export const saleQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  shiftId: z.uuid().optional(),
  kind: z.enum(SALE_KINDS).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type SaleQuery = z.infer<typeof saleQuerySchema>;

export const lookupQuerySchema = z.object({ receiptNo: z.string().trim().min(3).max(40), deviceId: z.uuid() });
export type LookupQuery = z.infer<typeof lookupQuerySchema>;

export interface RecordContext {
  device: DeviceRow;
  occurredAt: string;
  /** The till's last successful sync BEFORE this batch (for the lock check). */
  previousSyncAt: Date | null;
  settings: TenantSettings;
}

/**
 * Records sales, returns and exchanges arriving from tills (SRS 4.2-4.4, 8.3).
 *
 * The server recomputes every total from the lines with the shared pricing
 * code. Only malformed documents are rejected; a sale that breaks a business
 * rule (discount above the product cap, stock below zero, expired return
 * window, ...) is stored as it happened and raises an alert, because the
 * customer has already left the shop with the goods.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly stock: StockService,
    private readonly shifts: ShiftsService,
    private readonly alerts: AlertsService,
  ) {}

  async record(sale: SaleInput, ctx: RecordContext): Promise<EventOutcome> {
    const db = this.tenantDb.db();
    const { tenantId } = this.tenantDb.context();
    const { device } = ctx;
    const currency = device.currency ?? '';

    // 1. Idempotency at document level (the event ledger catches most replays first).
    const same = await db.selectFrom('sales').select(['id', 'deviceId']).where('id', '=', sale.id).executeTakeFirst();
    if (same)
      return same.deviceId === device.id ? EventOutcome.duplicate() : EventOutcome.rejected('SALE_ID_TAKEN', 'Sale id belongs to another till');
    const receiptTaken = await db
      .selectFrom('sales')
      .select('id')
      .where(sql<boolean>`lower(receipt_no) = lower(${sale.receiptNo})`)
      .executeTakeFirst();
    if (receiptTaken) return EventOutcome.rejected('RECEIPT_NO_TAKEN', `Receipt number ${sale.receiptNo} is already used`);

    // 2. Dependencies: the shift (same till) and, for returns/exchanges, the original sale.
    const shift = await db.selectFrom('shifts').select(['id', 'deviceId', 'status']).where('id', '=', sale.shiftId).executeTakeFirst();
    if (!shift) {
      const rejectedOpen = await db
        .selectFrom('syncEvents')
        .select('eventId')
        .where('status', '=', 'rejected')
        .where('type', '=', 'shift.open')
        .where(sql<boolean>`error->'details'->>'shiftId' = ${sale.shiftId}`)
        .executeTakeFirst();
      if (rejectedOpen) return EventOutcome.rejected('SHIFT_REJECTED', 'The shift of this sale was rejected');
      return EventOutcome.retry('SHIFT_NOT_SYNCED', 'Shift has not reached the server yet');
    }
    if (shift.deviceId !== device.id) return EventOutcome.rejected('SHIFT_OTHER_DEVICE', 'Shift belongs to another till');

    const cashier = await db.selectFrom('users').select('id').where('id', '=', sale.cashierId).executeTakeFirst();
    if (!cashier) return EventOutcome.rejected('UNKNOWN_CASHIER', 'Cashier is not a user of this company');

    const variantIds = [...new Set(sale.lines.map((l) => l.variantId))];
    const variants = await db
      .selectFrom('productVariants as v')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .select(['v.id', 'p.maxDiscountPct', 'p.isReturnable', 'p.isExchangeable'])
      .where('v.id', 'in', variantIds)
      .execute();
    const variantById = new Map(variants.map((v) => [v.id, v]));
    const unknown = variantIds.filter((id) => !variantById.has(id));
    if (unknown.length) return EventOutcome.rejected('UNKNOWN_VARIANT', 'Unknown product variant', { variantIds: unknown });

    let original: {
      id: string;
      locationId: string;
      currency: string;
      occurredAt: Date;
      lines: Map<string, { variantId: string; qty: number; returnedQty: number }>;
    } | null = null;
    if (sale.originalSaleId) {
      const o = await db
        .selectFrom('sales')
        .select(['id', 'locationId', 'currency', 'occurredAt'])
        .where('id', '=', sale.originalSaleId)
        .executeTakeFirst();
      if (!o) return EventOutcome.retry('ORIGINAL_NOT_SYNCED', 'Original sale has not reached the server yet');
      const lines = await this.linesWithReturned([o.id]);
      original = { ...o, lines: new Map(lines.map((l) => [l.id, { variantId: l.variantId, qty: l.qty, returnedQty: l.returnedQty }])) };
    }

    // 3. Structural checks on returned lines.
    for (const l of sale.lines) {
      if (l.qty > 0 && l.originalLineId) return EventOutcome.rejected('INVALID_LINE', 'A sold line cannot reference an original line');
      if (l.qty < 0 && l.originalLineId) {
        const ol = original?.lines.get(l.originalLineId);
        if (!ol) return EventOutcome.rejected('INVALID_LINE', 'Returned line is not part of the original sale');
        if (ol.variantId !== l.variantId) return EventOutcome.rejected('INVALID_LINE', 'Returned item differs from the original line');
      }
    }

    // 4. Totals are recomputed here; payments must settle them exactly.
    const totals = computeTotals(sale.lines, currency);
    if (paymentsTotalMinor(sale.payments, currency) !== toMinor(totals.total, currency)) {
      return EventOutcome.rejected('PAYMENT_MISMATCH', 'Payments do not add up to the sale total', { total: totals.total });
    }

    // 5. Persist.
    let customerId: string | null = null;
    if (sale.customer) {
      const { rows } = await sql<{ id: string }>`
        insert into customers (tenant_id, id, name, mobile) values (${tenantId}, gen_random_uuid(), ${sale.customer.name}, ${sale.customer.mobile})
        on conflict (tenant_id, mobile) do update set mobile = excluded.mobile
        returning id`.execute(db);
      customerId = rows[0]!.id;
    }

    await db
      .insertInto('sales')
      .values({
        tenantId,
        id: sale.id,
        receiptNo: sale.receiptNo,
        kind: sale.kind,
        locationId: device.locationId,
        deviceId: device.id,
        shiftId: sale.shiftId,
        cashierId: sale.cashierId,
        customerId,
        originalSaleId: sale.originalSaleId ?? null,
        currency,
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        total: totals.total,
        occurredAt: ctx.occurredAt,
      })
      .execute();
    await db
      .insertInto('saleLines')
      .values(
        sale.lines.map((l, i) => ({
          tenantId,
          id: l.id,
          saleId: sale.id,
          lineNo: i + 1,
          variantId: l.variantId,
          qty: l.qty,
          unitPrice: l.unitPrice,
          discountPct: l.discountPct,
          discountAmount: totals.lines[i]!.discountAmount,
          lineTotal: totals.lines[i]!.lineTotal,
          originalLineId: l.originalLineId ?? null,
        })),
      )
      .execute();
    if (sale.payments.length) {
      await db
        .insertInto('salePayments')
        .values(
          sale.payments.map((p, i) => ({
            tenantId,
            saleId: sale.id,
            seq: i + 1,
            method: p.method,
            amount: p.amount,
            tendered: p.tendered ?? null,
            reference: p.reference ?? null,
          })),
        )
        .execute();
    }

    // 6. Stock: the branch's own stock only (FR-INV-02). Never blocks; alerts below zero.
    // M3: units held for an approved reservation are not sellable; selling into them is reported.
    const negative: { variantId: string; onHand: number }[] = [];
    const intoReserved: { variantId: string; onHand: number; reserved: number }[] = [];
    for (const l of sale.lines) {
      const level = await this.stock.applyChange({
        locationId: device.locationId,
        variantId: l.variantId,
        qty: -l.qty,
        reason: sale.kind,
        refType: 'sale',
        refId: sale.id,
      });
      if (l.qty > 0 && level.onHand < 0) negative.push({ variantId: l.variantId, onHand: level.onHand });
      if (l.qty > 0 && level.reserved > 0 && level.onHand < level.reserved) intoReserved.push({ variantId: l.variantId, ...level });
    }

    // 7. Business rules -> alerts, never rejections.
    const alert = (type: Parameters<AlertsService['raise']>[0]['type'], details: Record<string, unknown>) =>
      this.alerts.raise({
        type,
        locationId: device.locationId,
        deviceId: device.id,
        refType: 'sale',
        refId: sale.id,
        details: { receiptNo: sale.receiptNo, ...details },
      });

    if (negative.length) await alert('negative_stock', { items: negative });
    if (intoReserved.length) await alert('reserved_stock_sold', { items: intoReserved });

    const grants = await this.access.load(sale.cashierId);
    const at = (p: Parameters<typeof grants.canAt>[0]) => grants.canAt(p, device.locationId);
    const missing: string[] = [];
    if (sale.lines.some((l) => l.qty > 0) && !at('pos.sell')) missing.push('pos.sell');
    if (sale.kind === 'return' && !at('pos.return')) missing.push('pos.return');
    if (sale.kind === 'exchange' && !at('pos.exchange')) missing.push('pos.exchange');

    const overLimit: { variantId: string; discountPct: number; maxDiscountPct: number }[] = [];
    for (const l of sale.lines) {
      const v = variantById.get(l.variantId)!;
      const issues = checkDiscount(l.discountPct, Number(v.maxDiscountPct), at('pos.discount'));
      if (issues.includes('DISCOUNT_NOT_PERMITTED') && !missing.includes('pos.discount')) missing.push('pos.discount');
      if (issues.includes('DISCOUNT_OVER_LIMIT'))
        overLimit.push({ variantId: l.variantId, discountPct: l.discountPct, maxDiscountPct: Number(v.maxDiscountPct) });
    }
    if (missing.length) await alert('permission_breach', { userId: sale.cashierId, permissions: missing });
    if (overLimit.length) await alert('discount_over_limit', { lines: overLimit });

    if (sale.kind !== 'sale') {
      const violations = new Set<RuleViolation>();
      const kind = sale.kind;
      if (!original) checkUnlinkedReturn(ctx.settings).forEach((v) => violations.add(v));
      else {
        // Several returned lines may point at the same original line; check their sum.
        const requested = new Map<string, number>();
        for (const l of sale.lines)
          if (l.qty < 0 && l.originalLineId) requested.set(l.originalLineId, (requested.get(l.originalLineId) ?? 0) - l.qty);
        for (const [lineId, qty] of requested) {
          const ol = original.lines.get(lineId)!;
          const v = variantById.get(ol.variantId)!;
          checkAfterSales({
            kind,
            original: { locationId: original.locationId, currency: original.currency, occurredAt: original.occurredAt },
            here: { locationId: device.locationId, currency },
            now: new Date(ctx.occurredAt),
            product: { isReturnable: v.isReturnable, isExchangeable: v.isExchangeable },
            soldQty: ol.qty,
            // Loaded before this document was inserted, so it excludes our own lines.
            alreadyReturnedQty: ol.returnedQty,
            requestedQty: qty,
            settings: ctx.settings,
          }).forEach((x) => violations.add(x));
        }
        if (sale.lines.some((l) => l.qty < 0 && !l.originalLineId)) violations.add('RECEIPT_REQUIRED');
      }
      if (violations.size) await alert('after_sales_rule', { kind, violations: [...violations] });
    }

    if (sale.kind === 'sale' && ctx.previousSyncAt) {
      const lockAt = ctx.previousSyncAt.getTime() + ctx.settings.offline.lockAfterHours * 3_600_000;
      if (new Date(ctx.occurredAt).getTime() > lockAt) await alert('sold_while_locked', { lastSyncAt: ctx.previousSyncAt.toISOString() });
    }

    if (shift.status === 'closed') {
      await this.shifts.recomputeClosed(shift.id);
      await alert('sale_after_shift_close', { shiftId: shift.id });
    }
    return EventOutcome.applied();
  }

  // ------------------------------------------------------------------ reads

  async list(q: SaleQuery): Promise<Paginated<SaleDto>> {
    const scope = this.access.current().locationsFor('pos.monitor');
    if (scope !== 'all' && !scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    let base = this.tenantDb.db().selectFrom('sales as s');
    if (scope !== 'all') base = base.where('s.locationId', 'in', scope);
    if (q.locationId) base = base.where('s.locationId', '=', q.locationId);
    if (q.shiftId) base = base.where('s.shiftId', '=', q.shiftId);
    if (q.kind) base = base.where('s.kind', '=', q.kind);
    if (q.from) base = base.where('s.occurredAt', '>=', new Date(q.from));
    if (q.to) base = base.where('s.occurredAt', '<', new Date(q.to));
    if (q.search) base = base.where('s.receiptNo', 'ilike', `%${q.search}%`);
    const [{ total }, ids] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('s.id')
        .orderBy('s.occurredAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: await this.load(
        ids.map((r) => r.id),
        false,
      ),
    };
  }

  async get(id: string): Promise<SaleDto> {
    const [dto] = await this.load([id], true);
    if (!dto) throw AppError.notFound('Sale');
    this.access.assertAt(dto.location.id, 'pos.monitor');
    return dto;
  }

  /** Receipt data for a reprint from the back office. */
  async receipt(id: string): Promise<ReceiptData> {
    const sale = await this.get(id);
    const tenant = await this.tenantDb.db().selectFrom('tenants').select('name').executeTakeFirstOrThrow();
    return toReceiptData(sale, tenant.name);
  }

  /**
   * Finds a sale by receipt number for a return or exchange at a till. The
   * till evaluates the tenant's rules (window, branch, flags) on the result;
   * the server evaluates them again when the return is synced.
   */
  async lookup(q: LookupQuery, device: DeviceRow): Promise<SaleDto> {
    this.access.assertAt(device.locationId, 'pos.return', 'pos.exchange');
    const row = await this.tenantDb
      .db()
      .selectFrom('sales')
      .select('id')
      .where(sql<boolean>`lower(receipt_no) = lower(${q.receiptNo})`)
      .executeTakeFirst();
    if (!row) throw AppError.notFound('Sale');
    const [dto] = await this.load([row.id], true);
    return dto!;
  }

  private async load(ids: string[], withLines: boolean): Promise<SaleDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('sales as s')
      .innerJoin('locations as l', 'l.id', 's.locationId')
      .innerJoin('users as u', 'u.id', 's.cashierId')
      .leftJoin('customers as c', 'c.id', 's.customerId')
      .leftJoin('sales as o', 'o.id', 's.originalSaleId')
      .select([
        's.id',
        's.receiptNo',
        's.kind',
        's.deviceId',
        's.shiftId',
        's.currency',
        's.subtotal',
        's.discountTotal',
        's.total',
        's.occurredAt',
        's.syncedAt',
        'l.id as locationId',
        'l.code as locationCode',
        'l.nameEn as locationNameEn',
        'l.nameAr as locationNameAr',
        'u.id as cashierId',
        'u.fullName as cashierName',
        'c.id as customerId',
        'c.name as customerName',
        'c.mobile as customerMobile',
        'o.id as originalId',
        'o.receiptNo as originalReceiptNo',
      ])
      .where('s.id', 'in', ids)
      .execute();

    const lines = withLines ? await this.linesWithReturned(ids) : [];
    const payments = withLines
      ? await db
          .selectFrom('salePayments')
          .select(['saleId', 'seq', 'method', 'amount', 'tendered', 'reference'])
          .where('saleId', 'in', ids)
          .orderBy('seq')
          .execute()
      : [];

    const money = (v: string, c: string) => fromMinor(toMinor(v, c), c);
    const order = new Map(ids.map((id, i) => [id, i]));
    return rows
      .map((r): SaleDto => ({
        id: r.id,
        receiptNo: r.receiptNo,
        kind: r.kind,
        location: { id: r.locationId, code: r.locationCode, nameEn: r.locationNameEn, nameAr: r.locationNameAr },
        deviceId: r.deviceId,
        shiftId: r.shiftId,
        cashier: { id: r.cashierId, fullName: r.cashierName },
        customer: r.customerId ? { id: r.customerId, name: r.customerName ?? '', mobile: r.customerMobile ?? '' } : null,
        originalSale: r.originalId ? { id: r.originalId, receiptNo: r.originalReceiptNo ?? '' } : null,
        currency: r.currency,
        subtotal: money(r.subtotal, r.currency),
        discountTotal: money(r.discountTotal, r.currency),
        total: money(r.total, r.currency),
        occurredAt: r.occurredAt.toISOString(),
        syncedAt: r.syncedAt.toISOString(),
        ...(withLines
          ? {
              lines: lines
                .filter((l) => l.saleId === r.id)
                .map(({ saleId: _s, ...l }) => ({
                  ...l,
                  unitPrice: money(l.unitPrice, r.currency),
                  discountAmount: money(l.discountAmount, r.currency),
                  lineTotal: money(l.lineTotal, r.currency),
                })),
              payments: payments
                .filter((p) => p.saleId === r.id)
                .map((p) => ({
                  method: p.method,
                  amount: money(p.amount, r.currency),
                  tendered: p.tendered === null ? null : money(p.tendered, r.currency),
                  reference: p.reference,
                })),
            }
          : {}),
      }))
      .sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  private async linesWithReturned(saleIds: string[]): Promise<(SaleLineDto & { saleId: string })[]> {
    const rows = await this.tenantDb
      .db()
      .selectFrom('saleLines as sl')
      .innerJoin('productVariants as v', 'v.id', 'sl.variantId')
      .innerJoin('products as p', 'p.id', 'v.productId')
      .innerJoin('sizes as sz', 'sz.id', 'v.sizeId')
      .innerJoin('colours as c', 'c.id', 'v.colourId')
      .select((eb) => [
        'sl.id',
        'sl.saleId',
        'sl.lineNo',
        'sl.variantId',
        'v.sku',
        'v.barcode',
        'p.nameEn as productNameEn',
        'p.nameAr as productNameAr',
        'sz.code as size',
        'c.nameEn as colourEn',
        'c.nameAr as colourAr',
        'sl.qty',
        'sl.unitPrice',
        'sl.discountPct',
        'sl.discountAmount',
        'sl.lineTotal',
        'sl.originalLineId',
        'p.isReturnable',
        'p.isExchangeable',
        eb
          .selectFrom('saleLines as r')
          .select(sql<number>`coalesce(-sum(r.qty), 0)::int`.as('n'))
          .whereRef('r.originalLineId', '=', 'sl.id')
          .as('returnedQty'),
      ])
      .where('sl.saleId', 'in', saleIds)
      .orderBy('sl.lineNo')
      .execute();
    return rows.map((r) => ({ ...r, discountPct: Number(r.discountPct), returnedQty: Number(r.returnedQty ?? 0) }));
  }
}

export function toReceiptData(sale: SaleDto, tenantName: string): ReceiptData {
  return {
    tenantName,
    branch: { code: sale.location.code, nameEn: sale.location.nameEn, nameAr: sale.location.nameAr },
    receiptNo: sale.receiptNo,
    kind: sale.kind,
    occurredAt: sale.occurredAt,
    cashierName: sale.cashier.fullName,
    customer: sale.customer ? { name: sale.customer.name, mobile: sale.customer.mobile } : null,
    currency: sale.currency,
    originalReceiptNo: sale.originalSale?.receiptNo ?? null,
    lines: (sale.lines ?? []).map((l) => ({
      nameEn: l.productNameEn,
      nameAr: l.productNameAr,
      size: l.size,
      colourEn: l.colourEn,
      colourAr: l.colourAr,
      barcode: l.barcode,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discountPct: l.discountPct,
      discountAmount: l.discountAmount,
      lineTotal: l.lineTotal,
    })),
    subtotal: sale.subtotal,
    discountTotal: sale.discountTotal,
    total: sale.total,
    payments: (sale.payments ?? []).map((p) => ({ method: p.method, amount: p.amount, tendered: p.tendered })),
  };
}
