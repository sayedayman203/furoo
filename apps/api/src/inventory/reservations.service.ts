import { HttpStatus, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ERROR_CODES,
  type CreateReservationInput,
  type Paginated,
  type ReservationDto,
  type ReservationQuery,
  type ReservationStatus,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { PlatformDb } from '../database/platform-db.service';
import { TenantDb } from '../database/tenant-db.service';
import { AlertsService } from '../pos/alerts.service';
import { StockService } from '../pos/stock.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { CountersService } from '../tenancy/counters.service';
import { docNumber, RefsService } from './refs.service';
import { canAny, scopeOf, STOCK_VIEW_PERMS } from './scope';
import { TransfersService } from './transfers.service';
import { WorkflowService } from './workflow.service';

/**
 * Cross-branch customer reservations (SRS 4.4).
 *
 *   pending_approval -> held -> in_transit -> arrived
 *        |-> returned / rejected   |-> expired (sweeper) / cancelled
 *
 * Nothing is held before approval (FR-RES-02): the source may still sell.
 * On approval the units move into the source's `reserved` bucket with a
 * `reservation_hold` movement (so they leave available stock and the tills'
 * sellable count, FR-RES-03) and an approved transfer is created for them
 * (FR-RES-05). Dispatching that transfer releases the hold and ships the
 * units; an expired hold is released automatically (FR-RES-04).
 */
@Injectable()
export class ReservationsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('ReservationSweeper');
  private timer?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly platformDb: PlatformDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly stock: StockService,
    private readonly alerts: AlertsService,
    private readonly settings: SettingsService,
    private readonly workflow: WorkflowService,
    private readonly transfers: TransfersService,
  ) {}

  onModuleInit(): void {
    this.workflow.register('reservation', {
      onApproved: (id) => this.hold(id),
      onRejected: async (id) => this.setStatus(id, 'rejected'),
      onReturned: async (id) => this.setStatus(id, 'returned'),
    });
    this.transfers.linkReservations({
      beforeDispatch: (id) => this.releaseForDispatch(id),
      onReceived: async (id) => this.setStatus(id, 'arrived'),
    });
    // In-process job runner (see README "Background jobs"): one sweep a minute.
    const interval = Number(process.env.RESERVATION_SWEEP_MS ?? 60_000);
    if (process.env.NODE_ENV !== 'test' && interval > 0) {
      this.timer = setInterval(() => void this.sweep().catch((e: unknown) => this.logger.error(e)), interval);
      this.timer.unref();
    }
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ------------------------------------------------------------ commands

  async create(input: CreateReservationInput): Promise<ReservationDto> {
    this.access.assertAt(input.requestingLocationId, 'transfers.request');
    if (input.sourceId === input.requestingLocationId)
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'Source and requesting location must differ');
    const locs = await this.refs.locations([input.sourceId, input.requestingLocationId]);
    if (!locs.get(input.sourceId)?.isActive || !locs.get(input.requestingLocationId)?.isActive) throw AppError.notFound('Location');
    const variant = (await this.refs.requireVariants([input.variantId])).get(input.variantId)!;

    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    // FR-CUS-01: customers are a name + mobile, shared with the tills.
    let customer = await db.selectFrom('customers').select(['id', 'name']).where('mobile', '=', input.customer.mobile).executeTakeFirst();
    if (!customer) {
      customer = { id: randomUUID(), name: input.customer.name };
      await db.insertInto('customers').values({ tenantId, id: customer.id, name: input.customer.name, mobile: input.customer.mobile }).execute();
    }
    const number = docNumber('RS', await this.counters.next('doc.reservation'));
    const r = await db
      .insertInto('reservations')
      .values({
        tenantId,
        number,
        sourceLocationId: input.sourceId,
        requestingLocationId: input.requestingLocationId,
        variantId: input.variantId,
        qty: input.qty,
        customerId: customer.id,
        note: input.note ?? null,
        requestedBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({
      action: 'reservation.create',
      entityType: 'reservation',
      entityId: r.id,
      locationId: input.requestingLocationId,
      after: { number, qty: input.qty, variant: variant.sku },
    });
    await this.startApproval(r.id);
    return this.get(r.id);
  }

  async resubmit(id: string): Promise<ReservationDto> {
    const r = await this.lock(id);
    if (r.status !== 'returned') throw AppError.invalidState(`A ${r.status} reservation cannot be resubmitted`);
    this.access.assertAt(r.requestingLocationId, 'transfers.request');
    await this.setStatus(id, 'pending_approval');
    await this.startApproval(id);
    return this.get(id);
  }

  async cancel(id: string, reason?: string): Promise<ReservationDto> {
    const r = await this.lock(id);
    if (!['pending_approval', 'returned', 'held'].includes(r.status)) throw AppError.invalidState(`A ${r.status} reservation cannot be cancelled`);
    if (!canAny(this.access, ['transfers.request', 'transfers.approve'], r.requestingLocationId))
      this.access.assertAt(r.sourceLocationId, 'transfers.approve');
    if (r.status === 'pending_approval') await this.workflow.cancelPending(id, reason);
    if (r.status === 'held') await this.releaseHold(r, 'cancelled');
    else await this.setStatus(id, 'cancelled');
    await this.audit.record({
      action: 'reservation.cancel',
      entityType: 'reservation',
      entityId: id,
      locationId: r.requestingLocationId,
      after: { reason: reason ?? null },
    });
    return this.get(id);
  }

  /**
   * FR-RES-04: releases every hold that has expired. Finds the companies with
   * due holds through the platform connection (the only cross-tenant read),
   * then expires each company's holds inside that company's own RLS
   * transaction. Safe to run on several API instances at once: rows are
   * locked with SKIP LOCKED and re-checked.
   */
  async sweep(now = new Date()): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const tenants = await this.platformDb.kysely
        .selectFrom('reservations')
        .select('tenantId')
        .distinct()
        .where('status', '=', 'held')
        .where('expiresAt', '<=', now)
        .execute();
      let expired = 0;
      for (const { tenantId } of tenants) {
        expired += await this.tenantDb.run(tenantId, () => this.expireDue(now));
      }
      if (expired) this.logger.log(`Expired ${expired} reservation hold(s)`);
      return expired;
    } finally {
      this.sweeping = false;
    }
  }

  /** Expires due holds of the current tenant (used by the sweeper and by tests). */
  async expireDue(now = new Date()): Promise<number> {
    const due = await this.tenantDb
      .db()
      .selectFrom('reservations')
      .selectAll()
      .where('status', '=', 'held')
      .where('expiresAt', '<=', now)
      .forUpdate()
      .skipLocked()
      .execute();
    for (const r of due) {
      await this.releaseHold(r, 'expired');
      await this.alerts.raise({
        type: 'reservation_expired',
        locationId: r.sourceLocationId,
        refType: 'reservation',
        refId: r.id,
        details: { number: r.number, qty: r.qty, requestingLocationId: r.requestingLocationId },
      });
      await this.audit.record({ action: 'reservation.expire', entityType: 'reservation', entityId: r.id, locationId: r.sourceLocationId });
    }
    return due.length;
  }

  // ------------------------------------------------------------ reads

  async list(q: ReservationQuery): Promise<Paginated<ReservationDto>> {
    const scope = scopeOf(this.access, STOCK_VIEW_PERMS);
    let base = this.tenantDb.db().selectFrom('reservations as r').innerJoin('customers as c', 'c.id', 'r.customerId');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where((eb) => eb.or([eb('r.sourceLocationId', 'in', scope), eb('r.requestingLocationId', 'in', scope)]));
    }
    if (q.status) base = base.where('r.status', '=', q.status);
    if (q.locationId) {
      const loc = q.locationId;
      base = base.where((eb) => eb.or([eb('r.sourceLocationId', '=', loc), eb('r.requestingLocationId', '=', loc)]));
    }
    if (q.mobile) base = base.where('c.mobile', 'like', `%${q.mobile}%`);
    if (q.search) base = base.where((eb) => eb.or([eb('r.number', 'ilike', `%${q.search}%`), eb('c.name', 'ilike', `%${q.search}%`)]));
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('r.id')
        .orderBy('r.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.dtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<ReservationDto> {
    const [dto] = await this.dtos([id], true);
    if (!dto) throw AppError.notFound('Reservation');
    if (!canAny(this.access, STOCK_VIEW_PERMS, dto.source.id) && !canAny(this.access, STOCK_VIEW_PERMS, dto.requestingLocation.id))
      throw AppError.notFound('Reservation');
    return dto;
  }

  private async dtos(ids: string[], detail = false): Promise<ReservationDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('reservations as r')
      .innerJoin('customers as c', 'c.id', 'r.customerId')
      .leftJoin('transfers as t', 't.reservationId', 'r.id')
      .selectAll('r')
      .select([
        'c.name as customerName',
        'c.mobile as customerMobile',
        't.id as transferId',
        't.number as transferNumber',
        't.status as transferStatus',
      ])
      .where('r.id', 'in', ids)
      .execute();
    const [locs, variants, users] = await Promise.all([
      this.refs.locations(rows.flatMap((r) => [r.sourceLocationId, r.requestingLocationId])),
      this.refs.variants(rows.map((r) => r.variantId)),
      this.refs.users(rows.map((r) => r.requestedBy)),
    ]);
    const out: ReservationDto[] = [];
    for (const r of rows) {
      const dto: ReservationDto = {
        id: r.id,
        number: r.number,
        status: r.status,
        source: RefsService.loc(locs.get(r.sourceLocationId)!),
        requestingLocation: RefsService.loc(locs.get(r.requestingLocationId)!),
        variant: RefsService.variant(variants.get(r.variantId)!),
        qty: r.qty,
        customer: { name: r.customerName, mobile: r.customerMobile },
        expiresAt: r.expiresAt?.toISOString() ?? null,
        transfer: r.transferId ? { id: r.transferId, number: r.transferNumber!, status: r.transferStatus! } : null,
        note: r.note,
        requestedBy: r.requestedBy ? (users.get(r.requestedBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      };
      if (detail) dto.approvals = await this.workflow.forDocument(r.id);
      out.push(dto);
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  // ------------------------------------------------------------ internals

  private async startApproval(id: string): Promise<void> {
    const r = await this.lock(id);
    const locs = await this.refs.locations([r.sourceLocationId, r.requestingLocationId]);
    await this.workflow.start({
      process: 'reservation',
      documentId: id,
      documentNumber: r.number,
      homeLocationId: r.requestingLocationId,
      sides: { source: r.sourceLocationId, destination: r.requestingLocationId },
      lines: [{ variantId: r.variantId, qty: r.qty }],
      summary: `${locs.get(r.sourceLocationId)!.code} → ${locs.get(r.requestingLocationId)!.code}`,
    });
  }

  /** Approval: hold the units at the source and create the fulfilment transfer. */
  private async hold(id: string): Promise<void> {
    const r = await this.lock(id);
    const level = (await this.stock.lock(r.sourceLocationId, [r.variantId])).get(r.variantId)!;
    const available = level.onHand - level.reserved;
    if (available < r.qty) {
      throw new AppError(HttpStatus.CONFLICT, ERROR_CODES.INSUFFICIENT_STOCK, 'Not enough available stock at the source to hold', {
        lines: [{ variantId: r.variantId, qty: r.qty, available }],
      });
    }
    await this.stock.applyChange({
      locationId: r.sourceLocationId,
      variantId: r.variantId,
      qty: r.qty,
      bucket: 'reserved',
      reason: 'reservation_hold',
      refType: 'reservation',
      refId: id,
    });
    const s = await this.settings.get();
    const expiresAt = new Date(Date.now() + s.reservations.holdHours * 3_600_000);
    await this.tenantDb.db().updateTable('reservations').set({ status: 'held', expiresAt }).where('id', '=', id).execute();
    await this.transfers.createApproved({
      sourceId: r.sourceLocationId,
      destinationId: r.requestingLocationId,
      variantId: r.variantId,
      qty: r.qty,
      reservationId: id,
      requestedBy: r.requestedBy,
      note: `Reservation ${r.number}`,
    });
  }

  /** The fulfilment transfer is being dispatched: the hold becomes the shipment. */
  private async releaseForDispatch(id: string): Promise<void> {
    const r = await this.lock(id);
    if (r.status !== 'held') throw AppError.invalidState(`Reservation ${r.number} is ${r.status}`);
    await this.stock.applyChange({
      locationId: r.sourceLocationId,
      variantId: r.variantId,
      qty: -r.qty,
      bucket: 'reserved',
      reason: 'reservation_release',
      refType: 'reservation',
      refId: id,
    });
    await this.setStatus(id, 'in_transit');
  }

  private async releaseHold(
    r: { id: string; sourceLocationId: string; variantId: string; qty: number },
    status: 'expired' | 'cancelled',
  ): Promise<void> {
    await this.stock.applyChange({
      locationId: r.sourceLocationId,
      variantId: r.variantId,
      qty: -r.qty,
      bucket: 'reserved',
      reason: 'reservation_release',
      refType: 'reservation',
      refId: r.id,
    });
    await this.setStatus(r.id, status);
    await this.transfers.cancelForReservation(r.id);
  }

  private async lock(id: string) {
    const r = await this.tenantDb.db().selectFrom('reservations').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!r) throw AppError.notFound('Reservation');
    return r;
  }

  private async setStatus(id: string, status: ReservationStatus): Promise<void> {
    await this.tenantDb.db().updateTable('reservations').set({ status }).where('id', '=', id).execute();
  }
}
