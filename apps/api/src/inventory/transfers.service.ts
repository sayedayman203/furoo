import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import {
  ERROR_CODES,
  fullyReceived,
  inTransitQty,
  transferDiscrepancies,
  type CreateTransferInput,
  type DispatchTransferInput,
  type Paginated,
  type ReceiveTransferInput,
  type TransferDto,
  type TransferQuery,
  type TransferStatus,
  type UpdateTransferInput,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { AlertsService } from '../pos/alerts.service';
import { StockService } from '../pos/stock.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { CountersService } from '../tenancy/counters.service';
import { docNumber, RefsService } from './refs.service';
import { canAny, scopeOf, STOCK_VIEW_PERMS } from './scope';
import { WorkflowService } from './workflow.service';

const EDITABLE: TransferStatus[] = ['draft', 'returned'];
const CANCELLABLE: TransferStatus[] = ['draft', 'returned', 'pending_approval', 'approved'];

/** Hook the reservations service installs so transfers can move its status. */
export interface ReservationLink {
  beforeDispatch(reservationId: string, qtyDispatched: number): Promise<void>;
  onReceived(reservationId: string): Promise<void>;
}

/**
 * Transfers between any two locations (SRS 5.2).
 *
 *   draft -> pending_approval -> approved -> in_transit -> (partially_received) -> received
 *               |-> returned (edit, resubmit)   |-> rejected        any open state -> cancelled
 *
 * Stock math (FR-TRF-03): dispatch writes `transfer_out` at the source for
 * what actually shipped; each receipt writes `transfer_in` at the destination
 * for what actually arrived. Units in between are "in transit", derived from
 * the lines (dispatched - received), never stored twice. A final receipt that
 * differs from the dispatch flags the transfer and raises an alert (FR-TRF-04).
 */
@Injectable()
export class TransfersService implements OnModuleInit {
  private reservationLink?: ReservationLink;

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly stock: StockService,
    private readonly alerts: AlertsService,
    private readonly settings: SettingsService,
    private readonly workflow: WorkflowService,
  ) {}

  onModuleInit(): void {
    this.workflow.register('transfer', {
      onApproved: async (id) => {
        await this.setStatus(id, 'approved', { approvedAt: new Date() });
      },
      onRejected: async (id) => this.setStatus(id, 'rejected'),
      onReturned: async (id) => this.setStatus(id, 'returned'),
    });
  }

  linkReservations(link: ReservationLink): void {
    this.reservationLink = link;
  }

  // ------------------------------------------------------------ commands

  async create(input: CreateTransferInput): Promise<TransferDto> {
    this.assertRequester(input.sourceId, input.destinationId);
    const locs = await this.refs.locations([input.sourceId, input.destinationId]);
    for (const id of [input.sourceId, input.destinationId]) {
      const l = locs.get(id);
      if (!l || !l.isActive) throw AppError.notFound('Location');
    }
    await this.refs.requireVariants(input.lines.map((l) => l.variantId));
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const number = docNumber('TR', await this.counters.next('doc.transfer'));
    const t = await db
      .insertInto('transfers')
      .values({
        tenantId,
        number,
        sourceLocationId: input.sourceId,
        destinationLocationId: input.destinationId,
        note: input.note ?? null,
        requestedBy: userId,
        status: 'draft',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.insertLines(t.id, input.lines);
    await this.audit.record({
      action: 'transfer.create',
      entityType: 'transfer',
      entityId: t.id,
      locationId: input.sourceId,
      after: { number, lines: input.lines },
    });
    if (input.submit) return this.submit(t.id);
    return this.get(t.id);
  }

  /** Internal: a transfer born approved (reservation fulfilment). */
  async createApproved(p: {
    sourceId: string;
    destinationId: string;
    variantId: string;
    qty: number;
    reservationId: string;
    requestedBy: string | null;
    note: string;
  }): Promise<string> {
    const { tenantId } = this.tenantDb.context();
    const number = docNumber('TR', await this.counters.next('doc.transfer'));
    const t = await this.tenantDb
      .db()
      .insertInto('transfers')
      .values({
        tenantId,
        number,
        sourceLocationId: p.sourceId,
        destinationLocationId: p.destinationId,
        reservationId: p.reservationId,
        requestedBy: p.requestedBy,
        note: p.note,
        status: 'approved',
        approvedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.insertLines(t.id, [{ variantId: p.variantId, qty: p.qty }]);
    return t.id;
  }

  async update(id: string, input: UpdateTransferInput): Promise<TransferDto> {
    const t = await this.lockTransfer(id);
    if (t.reservationId) throw AppError.invalidState('Reservation transfers are changed through the reservation');
    if (!EDITABLE.includes(t.status)) throw AppError.invalidState(`A ${t.status} transfer cannot be edited`);
    this.assertRequester(t.sourceLocationId, t.destinationLocationId);
    await this.refs.requireVariants(input.lines.map((l) => l.variantId));
    await this.tenantDb.db().deleteFrom('transferLines').where('transferId', '=', id).execute();
    await this.insertLines(id, input.lines);
    if (input.note !== undefined) await this.tenantDb.db().updateTable('transfers').set({ note: input.note }).where('id', '=', id).execute();
    await this.audit.record({ action: 'transfer.update', entityType: 'transfer', entityId: id, locationId: t.sourceLocationId, after: input });
    return this.get(id);
  }

  async submit(id: string): Promise<TransferDto> {
    const t = await this.lockTransfer(id);
    if (!EDITABLE.includes(t.status)) throw AppError.invalidState(`A ${t.status} transfer cannot be submitted`);
    this.assertRequester(t.sourceLocationId, t.destinationLocationId);
    const lines = await this.tenantDb.db().selectFrom('transferLines').select(['variantId', 'qtyRequested']).where('transferId', '=', id).execute();
    const locs = await this.refs.locations([t.sourceLocationId, t.destinationLocationId]);
    await this.setStatus(id, 'pending_approval');
    await this.workflow.start({
      process: 'transfer',
      documentId: id,
      documentNumber: t.number,
      homeLocationId: t.sourceLocationId,
      sides: { source: t.sourceLocationId, destination: t.destinationLocationId },
      lines: lines.map((l) => ({ variantId: l.variantId, qty: l.qtyRequested })),
      summary: `${locs.get(t.sourceLocationId)!.code} → ${locs.get(t.destinationLocationId)!.code}`,
    });
    return this.get(id);
  }

  async dispatch(id: string, input: DispatchTransferInput): Promise<TransferDto> {
    const t = await this.lockTransfer(id);
    if (t.status !== 'approved') throw AppError.invalidState(`Only approved transfers can be dispatched (this one is ${t.status})`);
    this.access.assertAt(t.sourceLocationId, 'transfers.dispatch');
    const db = this.tenantDb.db();
    const lines = await db.selectFrom('transferLines').selectAll().where('transferId', '=', id).orderBy('lineNo').execute();
    const wanted = new Map(input.lines?.map((l) => [l.variantId, l.qty]) ?? lines.map((l) => [l.variantId, l.qtyRequested]));
    for (const v of wanted.keys()) if (!lines.some((l) => l.variantId === v)) throw AppError.notFound(`Variant ${v} on this transfer`);
    const total = [...wanted.values()].reduce((s, q) => s + q, 0);
    if (total <= 0) throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'Nothing to dispatch');

    // A reservation's units are held at the source; release the hold first so they can leave.
    if (t.reservationId) await this.reservationLink?.beforeDispatch(t.reservationId, total);

    const levels = await this.stock.lock(t.sourceLocationId, [...wanted.keys()]);
    const short = [...wanted.entries()]
      .filter(([v, q]) => q > 0 && levels.get(v)!.onHand - levels.get(v)!.reserved < q)
      .map(([variantId, qty]) => ({ variantId, qty, available: levels.get(variantId)!.onHand - levels.get(variantId)!.reserved }));
    if (short.length)
      throw new AppError(HttpStatus.CONFLICT, ERROR_CODES.INSUFFICIENT_STOCK, 'Not enough available stock at the source', { lines: short });

    for (const l of lines) {
      const qty = wanted.get(l.variantId) ?? 0;
      await db.updateTable('transferLines').set({ qtyDispatched: qty }).where('transferId', '=', id).where('lineNo', '=', l.lineNo).execute();
      if (qty > 0)
        await this.stock.applyChange({
          locationId: t.sourceLocationId,
          variantId: l.variantId,
          qty: -qty,
          reason: 'transfer_out',
          refType: 'transfer',
          refId: id,
        });
    }
    const { userId } = this.tenantDb.context();
    await this.setStatus(id, 'in_transit', { dispatchedAt: new Date(), dispatchedBy: userId });
    await this.audit.record({
      action: 'transfer.dispatch',
      entityType: 'transfer',
      entityId: id,
      locationId: t.sourceLocationId,
      after: Object.fromEntries(wanted),
    });

    // FR-TRF-02: companies that do not confirm receipt get it confirmed with the dispatch.
    const s = await this.settings.get();
    if (s.inventory.autoReceiveTransfers) {
      return this.receiveInternal(
        id,
        { lines: [...wanted.entries()].map(([variantId, qty]) => ({ variantId, qty })), final: true, note: 'auto-received' },
        false,
      );
    }
    return this.get(id);
  }

  async receive(id: string, input: ReceiveTransferInput): Promise<TransferDto> {
    return this.receiveInternal(id, input, true);
  }

  async cancel(id: string, reason?: string): Promise<TransferDto> {
    const t = await this.lockTransfer(id);
    if (t.reservationId) throw AppError.invalidState('Cancel the reservation instead');
    if (!CANCELLABLE.includes(t.status)) throw AppError.invalidState(`A ${t.status} transfer cannot be cancelled`);
    if (
      !canAny(this.access, ['transfers.request', 'transfers.approve'], t.sourceLocationId) &&
      !canAny(this.access, ['transfers.request', 'transfers.approve'], t.destinationLocationId)
    ) {
      this.access.assertAt(t.sourceLocationId, 'transfers.request', 'transfers.approve');
    }
    if (t.status === 'pending_approval') await this.workflow.cancelPending(id, reason);
    await this.setStatus(id, 'cancelled');
    await this.audit.record({
      action: 'transfer.cancel',
      entityType: 'transfer',
      entityId: id,
      locationId: t.sourceLocationId,
      after: { reason: reason ?? null },
    });
    return this.get(id);
  }

  /** Internal (reservation expiry / cancel): drop an approved, not yet dispatched transfer. */
  async cancelForReservation(reservationId: string): Promise<void> {
    await this.tenantDb
      .db()
      .updateTable('transfers')
      .set({ status: 'cancelled' })
      .where('reservationId', '=', reservationId)
      .where('status', '=', 'approved')
      .execute();
  }

  // ------------------------------------------------------------ reads

  async list(q: TransferQuery): Promise<Paginated<TransferDto>> {
    const scope = scopeOf(this.access, STOCK_VIEW_PERMS);
    let base = this.tenantDb.db().selectFrom('transfers as t');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where((eb) => eb.or([eb('t.sourceLocationId', 'in', scope), eb('t.destinationLocationId', 'in', scope)]));
    }
    if (q.status) base = base.where('t.status', '=', q.status);
    if (q.locationId) {
      const loc = q.locationId;
      if (q.direction === 'out') base = base.where('t.sourceLocationId', '=', loc);
      else if (q.direction === 'in') base = base.where('t.destinationLocationId', '=', loc);
      else base = base.where((eb) => eb.or([eb('t.sourceLocationId', '=', loc), eb('t.destinationLocationId', '=', loc)]));
    }
    if (q.search) base = base.where('t.number', 'ilike', `%${q.search}%`);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('t.id')
        .orderBy('t.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const items = await this.dtos(rows.map((r) => r.id));
    return { items, total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<TransferDto> {
    const [dto] = await this.dtos([id], true);
    if (!dto) throw AppError.notFound('Transfer');
    if (!canAny(this.access, STOCK_VIEW_PERMS, dto.source.id) && !canAny(this.access, STOCK_VIEW_PERMS, dto.destination.id))
      throw AppError.notFound('Transfer');
    return dto;
  }

  async dtos(ids: string[], detail = false): Promise<TransferDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [rows, lines] = await Promise.all([
      db.selectFrom('transfers').selectAll().where('id', 'in', ids).execute(),
      db.selectFrom('transferLines').selectAll().where('transferId', 'in', ids).orderBy('lineNo').execute(),
    ]);
    const [locs, users, variants] = await Promise.all([
      this.refs.locations(rows.flatMap((r) => [r.sourceLocationId, r.destinationLocationId])),
      this.refs.users(rows.map((r) => r.requestedBy)),
      detail ? this.refs.variants(lines.map((l) => l.variantId)) : Promise.resolve(new Map()),
    ]);
    const out: TransferDto[] = [];
    for (const r of rows) {
      const own = lines.filter((l) => l.transferId === r.id);
      const dto: TransferDto = {
        id: r.id,
        number: r.number,
        status: r.status,
        source: RefsService.loc(locs.get(r.sourceLocationId)!),
        destination: RefsService.loc(locs.get(r.destinationLocationId)!),
        note: r.note,
        reservationId: r.reservationId,
        requestedBy: r.requestedBy ? (users.get(r.requestedBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        dispatchedAt: r.dispatchedAt?.toISOString() ?? null,
        receivedAt: r.receivedAt?.toISOString() ?? null,
        totals: {
          requested: own.reduce((s, l) => s + l.qtyRequested, 0),
          dispatched: own.reduce((s, l) => s + l.qtyDispatched, 0),
          received: own.reduce((s, l) => s + l.qtyReceived, 0),
          inTransit: ['in_transit', 'partially_received'].includes(r.status) ? own.reduce((s, l) => s + inTransitQty(l), 0) : 0,
          lines: own.length,
        },
        hasDiscrepancy: r.hasDiscrepancy,
      };
      if (detail) {
        dto.lines = own.map((l) => ({
          variant: RefsService.variant(variants.get(l.variantId)),
          qtyRequested: l.qtyRequested,
          qtyDispatched: l.qtyDispatched,
          qtyReceived: l.qtyReceived,
        }));
        dto.approvals = await this.workflow.forDocument(r.id);
      }
      out.push(dto);
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  // ------------------------------------------------------------ internals

  private async receiveInternal(id: string, input: ReceiveTransferInput, checkAccess: boolean): Promise<TransferDto> {
    const t = await this.lockTransfer(id);
    if (t.status !== 'in_transit' && t.status !== 'partially_received')
      throw AppError.invalidState(`Only dispatched transfers can be received (this one is ${t.status})`);
    if (checkAccess) this.access.assertAt(t.destinationLocationId, 'transfers.dispatch', 'transfers.request');
    const db = this.tenantDb.db();
    const lines = await db.selectFrom('transferLines').selectAll().where('transferId', '=', id).orderBy('lineNo').execute();
    const byVariant = new Map(lines.map((l) => [l.variantId, l]));
    for (const l of input.lines) if (!byVariant.has(l.variantId)) throw AppError.notFound(`Variant ${l.variantId} on this transfer`);

    for (const l of input.lines) {
      if (l.qty <= 0) continue;
      const line = byVariant.get(l.variantId)!;
      line.qtyReceived += l.qty;
      await db
        .updateTable('transferLines')
        .set({ qtyReceived: line.qtyReceived })
        .where('transferId', '=', id)
        .where('lineNo', '=', line.lineNo)
        .execute();
      await this.stock.applyChange({
        locationId: t.destinationLocationId,
        variantId: l.variantId,
        qty: l.qty,
        reason: 'transfer_in',
        refType: 'transfer',
        refId: id,
      });
    }

    const done = input.final || fullyReceived(lines);
    const { userId } = this.tenantDb.context();
    if (done) {
      const diffs = transferDiscrepancies(lines);
      await this.setStatus(id, 'received', { receivedAt: new Date(), receivedBy: userId, hasDiscrepancy: diffs.length > 0 });
      if (diffs.length) {
        await this.alerts.raise({
          type: 'transfer_discrepancy',
          locationId: t.destinationLocationId,
          refType: 'transfer',
          refId: id,
          details: { number: t.number, sourceLocationId: t.sourceLocationId, lines: diffs, note: input.note ?? null },
        });
      }
      if (t.reservationId) await this.reservationLink?.onReceived(t.reservationId);
    } else {
      await this.setStatus(id, 'partially_received');
    }
    await this.audit.record({
      action: 'transfer.receive',
      entityType: 'transfer',
      entityId: id,
      locationId: t.destinationLocationId,
      after: { lines: input.lines, final: done },
    });
    return this.get(id);
  }

  private assertRequester(sourceId: string, destinationId: string): void {
    if (canAny(this.access, ['transfers.request'], sourceId) || canAny(this.access, ['transfers.request'], destinationId)) return;
    this.access.assertAt(destinationId, 'transfers.request');
  }

  private async insertLines(transferId: string, lines: { variantId: string; qty: number }[]): Promise<void> {
    const { tenantId } = this.tenantDb.context();
    await this.tenantDb
      .db()
      .insertInto('transferLines')
      .values(lines.map((l, i) => ({ tenantId, transferId, lineNo: i + 1, variantId: l.variantId, qtyRequested: l.qty })))
      .execute();
  }

  private async lockTransfer(id: string) {
    const t = await this.tenantDb.db().selectFrom('transfers').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!t) throw AppError.notFound('Transfer');
    return t;
  }

  private async setStatus(
    id: string,
    status: TransferStatus,
    extra: Partial<{
      approvedAt: Date;
      dispatchedAt: Date;
      dispatchedBy: string | null;
      receivedAt: Date;
      receivedBy: string | null;
      hasDiscrepancy: boolean;
    }> = {},
  ) {
    await this.tenantDb
      .db()
      .updateTable('transfers')
      .set({ status, ...extra })
      .where('id', '=', id)
      .execute();
  }
}
