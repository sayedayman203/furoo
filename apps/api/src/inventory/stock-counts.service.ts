import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import {
  countVariances,
  ERROR_CODES,
  listQuerySchema,
  COUNT_STATUSES,
  varianceSummary,
  type CountScanInput,
  type CreateStockCountInput,
  type Paginated,
  type StockCountDto,
  type StockCountStatus,
} from '@mbr/shared';
import { z } from 'zod';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { StockService } from '../pos/stock.service';
import { AccessService } from '../rbac/access.service';
import { CountersService } from '../tenancy/counters.service';
import { docNumber, RefsService } from './refs.service';
import { canAny, scopeOf } from './scope';
import { WorkflowService } from './workflow.service';

export const countQuerySchema = listQuerySchema.extend({
  status: z.enum(COUNT_STATUSES).optional(),
  locationId: z.uuid().optional(),
});
export type CountQuery = z.infer<typeof countQuerySchema>;

const VIEW = ['stock_counts.run', 'stock_counts.approve', 'inventory.view'] as const;
const OPEN: StockCountStatus[] = ['counting', 'returned'];

/**
 * Barcode stock counts (SRS 5.4).
 *
 *   counting --submit--> pending_approval --approve--> approved (ledger adjusted)
 *      ^                       |--return--> returned (recount, resubmit)
 *      |                       |--reject--> rejected (book stock unchanged)
 *
 * Scans build up `counted_qty` per variant. Submitting snapshots the book
 * on-hand into each line and computes the variance (a FULL count also lists
 * every stocked variant that was never scanned as counted 0). Book stock is
 * untouched until the workflow approves; approval then writes one
 * `count_adjustment` movement per variance line referencing the count
 * (FR-STK-03/04). The posted variance is the one the approver saw.
 */
@Injectable()
export class StockCountsService implements OnModuleInit {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly stock: StockService,
    private readonly workflow: WorkflowService,
  ) {}

  onModuleInit(): void {
    this.workflow.register('stock_count', {
      onApproved: (id) => this.postAdjustments(id),
      onRejected: async (id) => this.setStatus(id, 'rejected', { decidedAt: new Date() }),
      onReturned: async (id) => this.setStatus(id, 'returned'),
    });
  }

  async create(input: CreateStockCountInput): Promise<StockCountDto> {
    this.access.assertAt(input.locationId, 'stock_counts.run');
    const loc = await this.refs.location(input.locationId);
    if (!loc.isActive) throw AppError.notFound('Location');
    const db = this.tenantDb.db();
    const open = await db
      .selectFrom('stockCounts')
      .select('number')
      .where('locationId', '=', input.locationId)
      .where('status', 'in', ['counting', 'returned', 'pending_approval'])
      .executeTakeFirst();
    if (open) throw AppError.conflict(`Count ${open.number} is still open for this location`, { number: open.number });
    const { tenantId, userId } = this.tenantDb.context();
    const number = docNumber('SC', await this.counters.next('doc.stock_count'));
    const c = await db
      .insertInto('stockCounts')
      .values({ tenantId, number, locationId: input.locationId, scope: input.scope, note: input.note ?? null, startedBy: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({
      action: 'stock_count.create',
      entityType: 'stock_count',
      entityId: c.id,
      locationId: input.locationId,
      after: { number, scope: input.scope },
    });
    return this.get(c.id);
  }

  /** One scan (or a typed quantity). Returns the variant's running count. */
  async scan(id: string, input: CountScanInput): Promise<{ variantId: string; countedQty: number; sku: string }> {
    const c = await this.lock(id);
    if (!OPEN.includes(c.status)) throw AppError.invalidState(`A ${c.status} count cannot be scanned into`);
    this.access.assertAt(c.locationId, 'stock_counts.run');
    const db = this.tenantDb.db();
    const v = await db
      .selectFrom('productVariants')
      .select(['id', 'sku'])
      .where((eb) => (input.variantId ? eb('id', '=', input.variantId) : eb.or([eb('barcode', '=', input.barcode!), eb('sku', '=', input.barcode!)])))
      .executeTakeFirst();
    if (!v) throw AppError.notFound('Barcode');
    const cur = await db
      .selectFrom('stockCountLines')
      .select('countedQty')
      .where('countId', '=', id)
      .where('variantId', '=', v.id)
      .executeTakeFirst();
    const next = input.mode === 'set' ? input.qty : (cur?.countedQty ?? 0) + input.qty;
    if (next < 0) throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'Counted quantity cannot be negative');
    const { tenantId } = this.tenantDb.context();
    if (cur) await db.updateTable('stockCountLines').set({ countedQty: next }).where('countId', '=', id).where('variantId', '=', v.id).execute();
    else await db.insertInto('stockCountLines').values({ tenantId, countId: id, variantId: v.id, countedQty: next }).execute();
    return { variantId: v.id, countedQty: next, sku: v.sku };
  }

  /** Close counting: snapshot book stock, compute variance, send for approval. */
  async submit(id: string): Promise<StockCountDto> {
    const c = await this.lock(id);
    if (!OPEN.includes(c.status)) throw AppError.invalidState(`A ${c.status} count cannot be submitted`);
    this.access.assertAt(c.locationId, 'stock_counts.run');
    const db = this.tenantDb.db();
    const { tenantId } = this.tenantDb.context();
    const lines = await db.selectFrom('stockCountLines').select(['variantId', 'countedQty']).where('countId', '=', id).execute();
    if (!lines.length && c.scope === 'partial') throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'Nothing has been counted');
    // Lock the book levels for the snapshot so a concurrent sale lands before or after it, not during.
    const levels = await db.selectFrom('stockLevels').select(['variantId', 'onHand']).where('locationId', '=', c.locationId).forUpdate().execute();
    const book = new Map(levels.map((l) => [l.variantId, l.onHand]));
    const counted = new Map(lines.map((l) => [l.variantId, l.countedQty]));
    const variances = countVariances(counted, book, c.scope);

    for (const v of variances) {
      if (counted.has(v.variantId))
        await db.updateTable('stockCountLines').set({ bookQty: v.bookQty }).where('countId', '=', id).where('variantId', '=', v.variantId).execute();
      else
        await db.insertInto('stockCountLines').values({ tenantId, countId: id, variantId: v.variantId, countedQty: 0, bookQty: v.bookQty }).execute();
    }
    const summary = varianceSummary(variances);
    await this.setStatus(id, 'pending_approval', { submittedAt: new Date() });
    await this.audit.record({ action: 'stock_count.submit', entityType: 'stock_count', entityId: id, locationId: c.locationId, after: summary });

    const changed = variances.filter((v) => v.variance !== 0);
    if (!changed.length) {
      // Nothing to adjust: no approval needed.
      await this.setStatus(id, 'approved', { decidedAt: new Date() });
      return this.get(id);
    }
    const loc = await this.refs.location(c.locationId);
    await this.workflow.start({
      process: 'stock_count',
      documentId: id,
      documentNumber: c.number,
      homeLocationId: c.locationId,
      sides: { location: c.locationId },
      lines: changed.map((v) => ({ variantId: v.variantId, qty: Math.abs(v.variance) })),
      summary: `${loc.code}: +${summary.surplus} / -${summary.shortage}`,
    });
    return this.get(id);
  }

  async cancel(id: string): Promise<StockCountDto> {
    const c = await this.lock(id);
    if (![...OPEN, 'pending_approval'].includes(c.status)) throw AppError.invalidState(`A ${c.status} count cannot be cancelled`);
    this.access.assertAt(c.locationId, 'stock_counts.run', 'stock_counts.approve');
    if (c.status === 'pending_approval') await this.workflow.cancelPending(id);
    await this.setStatus(id, 'cancelled', { decidedAt: new Date() });
    await this.audit.record({ action: 'stock_count.cancel', entityType: 'stock_count', entityId: id, locationId: c.locationId });
    return this.get(id);
  }

  async list(q: CountQuery): Promise<Paginated<StockCountDto>> {
    const scope = scopeOf(this.access, [...VIEW]);
    let base = this.tenantDb.db().selectFrom('stockCounts as c');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('c.locationId', 'in', scope);
    }
    if (q.status) base = base.where('c.status', '=', q.status);
    if (q.locationId) base = base.where('c.locationId', '=', q.locationId);
    if (q.search) base = base.where('c.number', 'ilike', `%${q.search}%`);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('c.id')
        .orderBy('c.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.dtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<StockCountDto> {
    const [dto] = await this.dtos([id], true);
    if (!dto || !canAny(this.access, [...VIEW], dto.location.id)) throw AppError.notFound('Stock count');
    return dto;
  }

  private async dtos(ids: string[], detail = false): Promise<StockCountDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [rows, lines] = await Promise.all([
      db.selectFrom('stockCounts').selectAll().where('id', 'in', ids).execute(),
      db.selectFrom('stockCountLines').selectAll().where('countId', 'in', ids).execute(),
    ]);
    const [locs, users, variants] = await Promise.all([
      this.refs.locations(rows.map((r) => r.locationId)),
      this.refs.users(rows.map((r) => r.startedBy)),
      detail ? this.refs.variants(lines.map((l) => l.variantId)) : Promise.resolve(new Map()),
    ]);
    const out: StockCountDto[] = [];
    for (const r of rows) {
      const own = lines.filter((l) => l.countId === r.id);
      const withVariance = own.map((l) => ({ ...l, variance: l.bookQty === null ? null : l.countedQty - l.bookQty }));
      const vs = varianceSummary(
        withVariance
          .filter((l) => l.variance !== null)
          .map((l) => ({ variantId: l.variantId, bookQty: l.bookQty!, countedQty: l.countedQty, variance: l.variance! })),
      );
      const dto: StockCountDto = {
        id: r.id,
        number: r.number,
        status: r.status,
        scope: r.scope,
        location: RefsService.loc(locs.get(r.locationId)!),
        note: r.note,
        startedBy: r.startedBy ? (users.get(r.startedBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        submittedAt: r.submittedAt?.toISOString() ?? null,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        summary: {
          lines: own.length,
          counted: own.reduce((s, l) => s + l.countedQty, 0),
          surplus: vs.surplus,
          shortage: vs.shortage,
          linesWithVariance: vs.linesWithVariance,
        },
      };
      if (detail) {
        dto.lines = withVariance
          .map((l) => ({
            variant: RefsService.variant(variants.get(l.variantId)),
            countedQty: l.countedQty,
            bookQty: l.bookQty,
            variance: l.variance,
          }))
          .sort((a, b) => Math.abs(b.variance ?? 0) - Math.abs(a.variance ?? 0) || a.variant.sku.localeCompare(b.variant.sku));
        dto.approvals = await this.workflow.forDocument(r.id);
      }
      out.push(dto);
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  private async postAdjustments(id: string): Promise<void> {
    const c = await this.lock(id);
    const lines = await this.tenantDb.db().selectFrom('stockCountLines').selectAll().where('countId', '=', id).execute();
    for (const l of lines) {
      const variance = l.bookQty === null ? 0 : l.countedQty - l.bookQty;
      if (variance !== 0)
        await this.stock.applyChange({
          locationId: c.locationId,
          variantId: l.variantId,
          qty: variance,
          reason: 'count_adjustment',
          refType: 'stock_count',
          refId: id,
        });
    }
    await this.setStatus(id, 'approved', { decidedAt: new Date() });
  }

  private async lock(id: string) {
    const c = await this.tenantDb.db().selectFrom('stockCounts').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!c) throw AppError.notFound('Stock count');
    return c;
  }

  private async setStatus(id: string, status: StockCountStatus, extra: Partial<{ submittedAt: Date; decidedAt: Date }> = {}): Promise<void> {
    await this.tenantDb
      .db()
      .updateTable('stockCounts')
      .set({ status, ...extra })
      .where('id', '=', id)
      .execute();
  }
}
