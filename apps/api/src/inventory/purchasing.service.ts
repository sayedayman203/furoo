import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  ERROR_CODES,
  type CreatePurchaseOrderInput,
  type CreateSupplierInput,
  type GoodsReceiptDto,
  type ListQuery,
  type ManufactureReceiptInput,
  type Paginated,
  type PurchaseOrderDto,
  type ReceivePurchaseOrderInput,
  type SupplierDto,
  type SupplierPaymentInput,
} from '@mbr/shared';
import { z } from 'zod';
import { listQuerySchema, PO_STATUSES } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { AlertsService } from '../pos/alerts.service';
import { StockService } from '../pos/stock.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { CountersService } from '../tenancy/counters.service';
import { docNumber, RefsService } from './refs.service';
import { canAny, scopeOf } from './scope';

export const poQuerySchema = listQuerySchema.extend({
  status: z.enum(PO_STATUSES).optional(),
  locationId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
});
export type PoQuery = z.infer<typeof poQuerySchema>;

export const receiptQuerySchema = listQuerySchema.extend({
  kind: z.enum(['purchase', 'manufacture']).optional(),
  locationId: z.uuid().optional(),
});
export type ReceiptQuery = z.infer<typeof receiptQuerySchema>;

const VIEW = ['purchases.manage', 'inventory.view'] as const;

/** Exact decimal multiplication for money (3 dp max) without floating drift. */
function money(qty: number, unitCost: string): bigint {
  const [i, f = ''] = unitCost.split('.');
  return BigInt(qty) * BigInt(i! + f.padEnd(3, '0'));
}
function fmt(milli: bigint): string {
  const neg = milli < 0n;
  const a = neg ? -milli : milli;
  return `${neg ? '-' : ''}${a / 1000n}.${(a % 1000n).toString().padStart(3, '0').slice(0, 2)}`;
}

/**
 * Purchasing and stock-in (SRS 5.3). Two receipt kinds, each switchable per
 * tenant (`inventory.purchasing`, `inventory.manufacturing`):
 *   - purchase: against a supplier order; ordered vs received is kept per line
 *   - manufacture: own finished goods, no supplier or invoice
 * Receipts are append-only and write `purchase_receipt` / `manufacture_receipt`
 * movements. Supplier balance per currency = value received - payments.
 */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly stock: StockService,
    private readonly alerts: AlertsService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------ suppliers

  async suppliers(q: ListQuery): Promise<Paginated<SupplierDto>> {
    let base = this.tenantDb.db().selectFrom('suppliers');
    if (q.search) base = base.where((eb) => eb.or([eb('name', 'ilike', `%${q.search}%`), eb('code', 'ilike', `%${q.search}%`)]));
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .selectAll()
        .orderBy('name')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const balances = await this.balances(rows.map((r) => r.id));
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        phone: r.phone,
        email: r.email,
        isActive: r.isActive,
        balances: balances.get(r.id) ?? [],
      })),
    };
  }

  async createSupplier(input: CreateSupplierInput): Promise<SupplierDto> {
    const { tenantId } = this.tenantDb.context();
    const row = await this.tenantDb
      .db()
      .insertInto('suppliers')
      .values({ tenantId, code: input.code, name: input.name, phone: input.phone ?? null, email: input.email ?? null })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'supplier.create', entityType: 'supplier', entityId: row.id, after: input });
    return { id: row.id, code: row.code, name: row.name, phone: row.phone, email: row.email, isActive: row.isActive, balances: [] };
  }

  async recordPayment(supplierId: string, input: SupplierPaymentInput): Promise<SupplierDto> {
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const s = await db.selectFrom('suppliers').selectAll().where('id', '=', supplierId).executeTakeFirst();
    if (!s) throw AppError.notFound('Supplier');
    const p = await db
      .insertInto('supplierPayments')
      .values({
        tenantId,
        supplierId,
        currency: input.currency,
        amount: input.amount,
        paidAt: input.paidAt,
        reference: input.reference ?? null,
        recordedBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'supplier.payment', entityType: 'supplier', entityId: supplierId, after: { paymentId: p.id, ...input } });
    const balances = await this.balances([supplierId]);
    return { id: s.id, code: s.code, name: s.name, phone: s.phone, email: s.email, isActive: s.isActive, balances: balances.get(s.id) ?? [] };
  }

  private async balances(ids: string[]): Promise<Map<string, SupplierDto['balances']>> {
    const out = new Map<string, SupplierDto['balances']>();
    if (!ids.length) return out;
    const db = this.tenantDb.db();
    const [received, paid] = await Promise.all([
      db
        .selectFrom('goodsReceipts as g')
        .innerJoin('goodsReceiptLines as l', 'l.receiptId', 'g.id')
        .select(['g.supplierId', 'g.currency', sql<string>`sum(l.qty * l.unit_cost)`.as('value')])
        .where('g.supplierId', 'in', ids)
        .groupBy(['g.supplierId', 'g.currency'])
        .execute(),
      db
        .selectFrom('supplierPayments')
        .select(['supplierId', 'currency', sql<string>`sum(amount)`.as('value')])
        .where('supplierId', 'in', ids)
        .groupBy(['supplierId', 'currency'])
        .execute(),
    ]);
    const toMilli = (v: string | null) => money(1, Number(v ?? 0).toFixed(3));
    const keyed = new Map<string, { supplierId: string; currency: string; received: bigint; paid: bigint }>();
    const get = (supplierId: string, currency: string) => {
      const k = `${supplierId}:${currency}`;
      if (!keyed.has(k)) keyed.set(k, { supplierId, currency, received: 0n, paid: 0n });
      return keyed.get(k)!;
    };
    for (const r of received) get(r.supplierId!, r.currency!).received += toMilli(r.value);
    for (const p of paid) get(p.supplierId, p.currency).paid += toMilli(p.value);
    for (const v of keyed.values()) {
      const list = out.get(v.supplierId) ?? [];
      list.push({ currency: v.currency, received: fmt(v.received), paid: fmt(v.paid), owed: fmt(v.received - v.paid) });
      out.set(v.supplierId, list);
    }
    return out;
  }

  // ------------------------------------------------------------ purchase orders

  async createOrder(input: CreatePurchaseOrderInput): Promise<PurchaseOrderDto> {
    await this.assertEnabled('purchasing');
    this.access.assertAt(input.locationId, 'purchases.manage');
    const db = this.tenantDb.db();
    const supplier = await db.selectFrom('suppliers').select(['id', 'isActive']).where('id', '=', input.supplierId).executeTakeFirst();
    if (!supplier?.isActive) throw AppError.notFound('Supplier');
    await this.refs.location(input.locationId);
    await this.refs.requireVariants(input.lines.map((l) => l.variantId));
    const { tenantId, userId } = this.tenantDb.context();
    const number = docNumber('PO', await this.counters.next('doc.purchase_order'));
    const po = await db
      .insertInto('purchaseOrders')
      .values({
        tenantId,
        number,
        supplierId: input.supplierId,
        locationId: input.locationId,
        currency: input.currency,
        expectedAt: input.expectedAt ?? null,
        note: input.note ?? null,
        createdBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('purchaseOrderLines')
      .values(input.lines.map((l, i) => ({ tenantId, poId: po.id, lineNo: i + 1, variantId: l.variantId, qtyOrdered: l.qty, unitCost: l.unitCost })))
      .execute();
    await this.audit.record({
      action: 'purchase_order.create',
      entityType: 'purchase_order',
      entityId: po.id,
      locationId: input.locationId,
      after: { number, lines: input.lines.length },
    });
    return this.getOrder(po.id);
  }

  async receiveOrder(id: string, input: ReceivePurchaseOrderInput): Promise<PurchaseOrderDto> {
    await this.assertEnabled('purchasing');
    const db = this.tenantDb.db();
    const po = await db.selectFrom('purchaseOrders').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!po) throw AppError.notFound('Purchase order');
    if (po.status !== 'ordered' && po.status !== 'partially_received') throw AppError.invalidState(`A ${po.status} order cannot be received`);
    this.access.assertAt(po.locationId, 'purchases.manage');
    const lines = await db.selectFrom('purchaseOrderLines').selectAll().where('poId', '=', id).orderBy('lineNo').execute();
    const byVariant = new Map(lines.map((l) => [l.variantId, l]));
    for (const l of input.lines) if (!byVariant.has(l.variantId)) throw AppError.notFound(`Variant ${l.variantId} on this order`);
    if (!input.lines.some((l) => l.qty > 0) && !input.close)
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'Nothing received');

    const { tenantId, userId } = this.tenantDb.context();
    const number = docNumber('GR', await this.counters.next('doc.goods_receipt'));
    const gr = await db
      .insertInto('goodsReceipts')
      .values({
        tenantId,
        number,
        kind: 'purchase',
        purchaseOrderId: id,
        supplierId: po.supplierId,
        locationId: po.locationId,
        currency: po.currency,
        invoiceNo: input.invoiceNo ?? null,
        note: input.note ?? null,
        receivedBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    let lineNo = 0;
    for (const l of input.lines) {
      const line = byVariant.get(l.variantId)!;
      const outstanding = Math.max(0, line.qtyOrdered - line.qtyReceived);
      await db
        .insertInto('goodsReceiptLines')
        .values({
          tenantId,
          receiptId: gr.id,
          lineNo: ++lineNo,
          variantId: l.variantId,
          qty: l.qty,
          qtyExpected: outstanding,
          unitCost: line.unitCost,
        })
        .execute();
      if (l.qty > 0) {
        line.qtyReceived += l.qty;
        await db
          .updateTable('purchaseOrderLines')
          .set({ qtyReceived: line.qtyReceived })
          .where('poId', '=', id)
          .where('lineNo', '=', line.lineNo)
          .execute();
        await this.stock.applyChange({
          locationId: po.locationId,
          variantId: l.variantId,
          qty: l.qty,
          reason: 'purchase_receipt',
          refType: 'goods_receipt',
          refId: gr.id,
        });
      }
    }
    const complete = lines.every((l) => l.qtyReceived >= l.qtyOrdered);
    const status = complete || input.close ? 'received' : 'partially_received';
    await db.updateTable('purchaseOrders').set({ status }).where('id', '=', id).execute();

    // FR-PUR-03: differences between ordered and received are flagged when the order closes (or over-receipt).
    const diffs = lines
      .filter((l) => (status === 'received' && l.qtyReceived !== l.qtyOrdered) || l.qtyReceived > l.qtyOrdered)
      .map((l) => ({ variantId: l.variantId, ordered: l.qtyOrdered, received: l.qtyReceived, difference: l.qtyReceived - l.qtyOrdered }));
    if (diffs.length) {
      await this.alerts.raise({
        type: 'receipt_discrepancy',
        locationId: po.locationId,
        refType: 'purchase_order',
        refId: id,
        details: { number: po.number, receiptNumber: number, lines: diffs },
      });
    }
    await this.audit.record({
      action: 'purchase_order.receive',
      entityType: 'purchase_order',
      entityId: id,
      locationId: po.locationId,
      after: { receipt: number, lines: input.lines, status },
    });
    return this.getOrder(id);
  }

  async cancelOrder(id: string): Promise<PurchaseOrderDto> {
    const db = this.tenantDb.db();
    const po = await db.selectFrom('purchaseOrders').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!po) throw AppError.notFound('Purchase order');
    this.access.assertAt(po.locationId, 'purchases.manage');
    if (po.status !== 'ordered') throw AppError.invalidState(`A ${po.status} order cannot be cancelled`);
    await db.updateTable('purchaseOrders').set({ status: 'cancelled' }).where('id', '=', id).execute();
    await this.audit.record({ action: 'purchase_order.cancel', entityType: 'purchase_order', entityId: id, locationId: po.locationId });
    return this.getOrder(id);
  }

  async orders(q: PoQuery): Promise<Paginated<PurchaseOrderDto>> {
    const scope = scopeOf(this.access, [...VIEW]);
    let base = this.tenantDb.db().selectFrom('purchaseOrders as po').innerJoin('suppliers as s', 's.id', 'po.supplierId');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('po.locationId', 'in', scope);
    }
    if (q.status) base = base.where('po.status', '=', q.status);
    if (q.locationId) base = base.where('po.locationId', '=', q.locationId);
    if (q.supplierId) base = base.where('po.supplierId', '=', q.supplierId);
    if (q.search) base = base.where((eb) => eb.or([eb('po.number', 'ilike', `%${q.search}%`), eb('s.name', 'ilike', `%${q.search}%`)]));
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('po.id')
        .orderBy('po.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.orderDtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async getOrder(id: string): Promise<PurchaseOrderDto> {
    const [dto] = await this.orderDtos([id], true);
    if (!dto || !canAny(this.access, [...VIEW], dto.location.id)) throw AppError.notFound('Purchase order');
    return dto;
  }

  private async orderDtos(ids: string[], detail = false): Promise<PurchaseOrderDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [rows, lines] = await Promise.all([
      db
        .selectFrom('purchaseOrders as po')
        .innerJoin('suppliers as s', 's.id', 'po.supplierId')
        .selectAll('po')
        .select(['s.code as supplierCode', 's.name as supplierName'])
        .where('po.id', 'in', ids)
        .execute(),
      db.selectFrom('purchaseOrderLines').selectAll().where('poId', 'in', ids).orderBy('lineNo').execute(),
    ]);
    const [locs, users, variants] = await Promise.all([
      this.refs.locations(rows.map((r) => r.locationId)),
      this.refs.users(rows.map((r) => r.createdBy)),
      detail ? this.refs.variants(lines.map((l) => l.variantId)) : Promise.resolve(new Map()),
    ]);
    const out: PurchaseOrderDto[] = [];
    for (const r of rows) {
      const own = lines.filter((l) => l.poId === r.id);
      const dto: PurchaseOrderDto = {
        id: r.id,
        number: r.number,
        status: r.status,
        supplier: { id: r.supplierId, code: r.supplierCode, name: r.supplierName },
        location: RefsService.loc(locs.get(r.locationId)!),
        currency: r.currency,
        expectedAt: r.expectedAt ? String(r.expectedAt).slice(0, 10) : null,
        note: r.note,
        total: fmt(own.reduce((s, l) => s + money(l.qtyOrdered, l.unitCost), 0n)),
        qtyOrdered: own.reduce((s, l) => s + l.qtyOrdered, 0),
        qtyReceived: own.reduce((s, l) => s + l.qtyReceived, 0),
        createdBy: r.createdBy ? (users.get(r.createdBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      };
      if (detail) {
        dto.lines = own.map((l) => ({
          variant: RefsService.variant(variants.get(l.variantId)),
          qtyOrdered: l.qtyOrdered,
          qtyReceived: l.qtyReceived,
          unitCost: l.unitCost,
        }));
        const receipts = await db.selectFrom('goodsReceipts').select('id').where('purchaseOrderId', '=', r.id).orderBy('receivedAt').execute();
        dto.receipts = await this.receiptDtos(
          receipts.map((x) => x.id),
          false,
        );
      }
      out.push(dto);
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  // ------------------------------------------------------------ receipts

  async manufactureReceipt(input: ManufactureReceiptInput): Promise<GoodsReceiptDto> {
    await this.assertEnabled('manufacturing');
    this.access.assertAt(input.locationId, 'purchases.manage');
    await this.refs.location(input.locationId);
    await this.refs.requireVariants(input.lines.map((l) => l.variantId));
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const number = docNumber('GR', await this.counters.next('doc.goods_receipt'));
    const gr = await db
      .insertInto('goodsReceipts')
      .values({ tenantId, number, kind: 'manufacture', locationId: input.locationId, note: input.note ?? null, receivedBy: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('goodsReceiptLines')
      .values(input.lines.map((l, i) => ({ tenantId, receiptId: gr.id, lineNo: i + 1, variantId: l.variantId, qty: l.qty })))
      .execute();
    for (const l of input.lines) {
      await this.stock.applyChange({
        locationId: input.locationId,
        variantId: l.variantId,
        qty: l.qty,
        reason: 'manufacture_receipt',
        refType: 'goods_receipt',
        refId: gr.id,
      });
    }
    await this.audit.record({
      action: 'goods_receipt.manufacture',
      entityType: 'goods_receipt',
      entityId: gr.id,
      locationId: input.locationId,
      after: { number, lines: input.lines },
    });
    return this.getReceipt(gr.id);
  }

  async receipts(q: ReceiptQuery): Promise<Paginated<GoodsReceiptDto>> {
    const scope = scopeOf(this.access, [...VIEW]);
    let base = this.tenantDb.db().selectFrom('goodsReceipts as g');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('g.locationId', 'in', scope);
    }
    if (q.kind) base = base.where('g.kind', '=', q.kind);
    if (q.locationId) base = base.where('g.locationId', '=', q.locationId);
    if (q.search) base = base.where('g.number', 'ilike', `%${q.search}%`);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('g.id')
        .orderBy('g.receivedAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.receiptDtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async getReceipt(id: string): Promise<GoodsReceiptDto> {
    const [dto] = await this.receiptDtos([id], true);
    if (!dto || !canAny(this.access, [...VIEW], dto.location.id)) throw AppError.notFound('Goods receipt');
    return dto;
  }

  private async receiptDtos(ids: string[], detail = false): Promise<GoodsReceiptDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [rows, lines] = await Promise.all([
      db
        .selectFrom('goodsReceipts as g')
        .leftJoin('suppliers as s', 's.id', 'g.supplierId')
        .leftJoin('purchaseOrders as po', 'po.id', 'g.purchaseOrderId')
        .selectAll('g')
        .select(['s.code as supplierCode', 's.name as supplierName', 'po.number as poNumber'])
        .where('g.id', 'in', ids)
        .execute(),
      db.selectFrom('goodsReceiptLines').selectAll().where('receiptId', 'in', ids).orderBy('lineNo').execute(),
    ]);
    const [locs, users, variants] = await Promise.all([
      this.refs.locations(rows.map((r) => r.locationId)),
      this.refs.users(rows.map((r) => r.receivedBy)),
      detail ? this.refs.variants(lines.map((l) => l.variantId)) : Promise.resolve(new Map()),
    ]);
    const out = rows.map((r): GoodsReceiptDto => {
      const own = lines.filter((l) => l.receiptId === r.id);
      const dto: GoodsReceiptDto = {
        id: r.id,
        number: r.number,
        kind: r.kind,
        purchaseOrder: r.purchaseOrderId ? { id: r.purchaseOrderId, number: r.poNumber! } : null,
        supplier: r.supplierId ? { id: r.supplierId, code: r.supplierCode!, name: r.supplierName! } : null,
        location: RefsService.loc(locs.get(r.locationId)!),
        currency: r.currency,
        invoiceNo: r.invoiceNo,
        note: r.note,
        receivedBy: r.receivedBy ? (users.get(r.receivedBy) ?? null) : null,
        receivedAt: r.receivedAt.toISOString(),
        totalQty: own.reduce((s, l) => s + l.qty, 0),
        totalCost: r.kind === 'purchase' ? fmt(own.reduce((s, l) => s + money(l.qty, l.unitCost ?? '0'), 0n)) : null,
      };
      if (detail)
        dto.lines = own.map((l) => ({
          variant: RefsService.variant(variants.get(l.variantId)),
          qty: l.qty,
          qtyExpected: l.qtyExpected,
          unitCost: l.unitCost,
        }));
      return dto;
    });
    const order = new Map(ids.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  private async assertEnabled(flow: 'purchasing' | 'manufacturing'): Promise<void> {
    const s = await this.settings.get();
    if (!s.inventory[flow]) throw AppError.forbidden(ERROR_CODES.PROCESS_DISABLED, `${flow} is turned off for this company`, { flow });
  }
}
