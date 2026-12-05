import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { fromMinor, listQuerySchema, summariseShift, toMinor, type Paginated, type PaymentMethod, type ShiftDto } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../rbac/access.service';
import { AlertsService } from './alerts.service';
import type { DeviceRow } from './devices.service';
import { EventOutcome } from './event-outcome';

export const shiftQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  status: z.enum(['open', 'closed']).optional(),
});
export type ShiftQuery = z.infer<typeof shiftQuerySchema>;

/**
 * Cashier shifts (SRS FR-POS-06). A shift is opened and closed on the till,
 * usually offline, and reaches the server as sync events. The variance
 * (counted - expected cash) is computed HERE from the synced payments, with
 * the same shared function the till used to show it to the cashier.
 */
/** Called inside the same transaction when a shift closes (M4: the cashbox collects its cash). */
export type ShiftClosedListener = (shift: {
  id: string;
  locationId: string;
  currency: string;
  openingFloat: string;
  countedCash: string;
  closedBy: string;
}) => Promise<void>;

@Injectable()
export class ShiftsService {
  private readonly closedListeners: ShiftClosedListener[] = [];

  onClosed(listener: ShiftClosedListener): void {
    this.closedListeners.push(listener);
  }

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
  ) {}

  async applyOpen(device: DeviceRow, p: { shiftId: string; cashierId: string; openingFloat: string }, occurredAt: string): Promise<EventOutcome> {
    const db = this.tenantDb.db();
    const existing = await db.selectFrom('shifts').select(['id', 'deviceId']).where('id', '=', p.shiftId).executeTakeFirst();
    if (existing)
      return existing.deviceId === device.id
        ? EventOutcome.duplicate()
        : EventOutcome.rejected('SHIFT_ID_TAKEN', 'Shift id belongs to another till', { shiftId: p.shiftId });

    const open = await db.selectFrom('shifts').select('id').where('deviceId', '=', device.id).where('status', '=', 'open').executeTakeFirst();
    if (open) return EventOutcome.rejected('SHIFT_ALREADY_OPEN', 'This till already has an open shift', { shiftId: p.shiftId, openShiftId: open.id });

    const cashier = await this.cashierAt(p.cashierId, device.locationId);
    if (!cashier) return EventOutcome.rejected('UNKNOWN_CASHIER', 'Cashier is not a user of this company', { shiftId: p.shiftId });

    const { tenantId } = this.tenantDb.context();
    await db
      .insertInto('shifts')
      .values({
        tenantId,
        id: p.shiftId,
        locationId: device.locationId,
        deviceId: device.id,
        currency: device.currency ?? '',
        openedBy: p.cashierId,
        openedAt: occurredAt,
        openingFloat: p.openingFloat,
      })
      .execute();
    if (!cashier.mayManageShifts) {
      await this.alerts.raise({
        type: 'permission_breach',
        locationId: device.locationId,
        deviceId: device.id,
        refType: 'shift',
        refId: p.shiftId,
        details: { permission: 'shifts.manage', userId: p.cashierId, action: 'open' },
      });
    }
    await this.audit.record({
      action: 'shift.open',
      entityType: 'shift',
      entityId: p.shiftId,
      locationId: device.locationId,
      after: { deviceId: device.id, openedBy: p.cashierId, openedAt: occurredAt, openingFloat: p.openingFloat },
    });
    return EventOutcome.applied();
  }

  async applyClose(
    device: DeviceRow,
    p: { shiftId: string; cashierId: string; countedCash: string; note?: string | null },
    occurredAt: string,
  ): Promise<EventOutcome> {
    const db = this.tenantDb.db();
    const shift = await db.selectFrom('shifts').selectAll().where('id', '=', p.shiftId).executeTakeFirst();
    if (!shift) return EventOutcome.retry('SHIFT_NOT_SYNCED', 'Shift has not reached the server yet');
    if (shift.deviceId !== device.id) return EventOutcome.rejected('SHIFT_OTHER_DEVICE', 'Shift belongs to another till');
    if (shift.status === 'closed') return EventOutcome.duplicate();

    const cashier = await this.cashierAt(p.cashierId, device.locationId);
    if (!cashier) return EventOutcome.rejected('UNKNOWN_CASHIER', 'Cashier is not a user of this company');

    const summary = summariseShift(shift.openingFloat, await this.payments(p.shiftId), p.countedCash, shift.currency);
    await db
      .updateTable('shifts')
      .set({
        status: 'closed',
        closedBy: p.cashierId,
        closedAt: occurredAt,
        countedCash: summary.countedCash,
        expectedCash: summary.expectedCash,
        variance: summary.variance,
        closeNote: p.note ?? null,
      })
      .where('id', '=', p.shiftId)
      .execute();
    for (const l of this.closedListeners) {
      await l({
        id: p.shiftId,
        locationId: shift.locationId,
        currency: shift.currency,
        openingFloat: shift.openingFloat,
        countedCash: summary.countedCash!,
        closedBy: p.cashierId,
      });
    }

    if (Number(summary.variance) !== 0) {
      await this.alerts.raise({
        type: 'shift_variance',
        locationId: device.locationId,
        deviceId: device.id,
        refType: 'shift',
        refId: p.shiftId,
        details: { expectedCash: summary.expectedCash, countedCash: summary.countedCash, variance: summary.variance, currency: shift.currency },
      });
    }
    if (!cashier.mayManageShifts) {
      await this.alerts.raise({
        type: 'permission_breach',
        locationId: device.locationId,
        deviceId: device.id,
        refType: 'shift',
        refId: p.shiftId,
        details: { permission: 'shifts.manage', userId: p.cashierId, action: 'close' },
      });
    }
    await this.audit.record({
      action: 'shift.close',
      entityType: 'shift',
      entityId: p.shiftId,
      locationId: device.locationId,
      after: { closedBy: p.cashierId, closedAt: occurredAt, ...summary },
    });
    return EventOutcome.applied();
  }

  /**
   * A sale that reaches the server after its shift's close (possible when an
   * earlier sync failed half-way) still counts: re-derive expected cash and
   * variance so the shift stays truthful, and tell the manager.
   */
  async recomputeClosed(shiftId: string): Promise<void> {
    const db = this.tenantDb.db();
    const shift = await db.selectFrom('shifts').selectAll().where('id', '=', shiftId).executeTakeFirstOrThrow();
    if (shift.status !== 'closed') return;
    const summary = summariseShift(shift.openingFloat, await this.payments(shiftId), shift.countedCash, shift.currency);
    await db.updateTable('shifts').set({ expectedCash: summary.expectedCash, variance: summary.variance }).where('id', '=', shiftId).execute();
    await this.audit.record({
      action: 'shift.recompute',
      entityType: 'shift',
      entityId: shiftId,
      locationId: shift.locationId,
      before: { expectedCash: shift.expectedCash, variance: shift.variance },
      after: { expectedCash: summary.expectedCash, variance: summary.variance },
    });
  }

  async list(q: ShiftQuery): Promise<Paginated<ShiftDto>> {
    const scope = this.access.current().locationsFor('pos.monitor');
    if (scope !== 'all' && !scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    let base = this.tenantDb.db().selectFrom('shifts as s');
    if (scope !== 'all') base = base.where('s.locationId', 'in', scope);
    if (q.locationId) base = base.where('s.locationId', '=', q.locationId);
    if (q.status) base = base.where('s.status', '=', q.status);
    const [{ total }, ids] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('s.id')
        .orderBy('s.openedAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { total: Number(total), page: q.page, pageSize: q.pageSize, items: await this.load(ids.map((r) => r.id)) };
  }

  async get(id: string): Promise<ShiftDto> {
    const [dto] = await this.load([id]);
    if (!dto) throw AppError.notFound('Shift');
    this.access.assertAt(dto.location.id, 'pos.monitor');
    return dto;
  }

  private async load(ids: string[]): Promise<ShiftDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('shifts as s')
      .innerJoin('locations as l', 'l.id', 's.locationId')
      .innerJoin('posDevices as d', 'd.id', 's.deviceId')
      .innerJoin('users as o', 'o.id', 's.openedBy')
      .leftJoin('users as c', 'c.id', 's.closedBy')
      .select([
        's.id',
        's.status',
        's.currency',
        's.openedAt',
        's.closedAt',
        's.openingFloat',
        's.expectedCash',
        's.countedCash',
        's.variance',
        's.closeNote',
        'l.id as locationId',
        'l.code as locationCode',
        'l.nameEn as locationNameEn',
        'l.nameAr as locationNameAr',
        'd.id as deviceId',
        'd.code as deviceCode',
        'd.name as deviceName',
        'o.id as openedById',
        'o.fullName as openedByName',
        'c.id as closedById',
        'c.fullName as closedByName',
      ])
      .where('s.id', 'in', ids)
      .execute();

    const stats = await db
      .selectFrom('sales as x')
      .leftJoin('salePayments as p', (j) => j.onRef('p.saleId', '=', 'x.id'))
      .select([
        'x.shiftId',
        sql<number>`count(distinct x.id)::int`.as('salesCount'),
        sql<string>`coalesce(sum(p.amount) filter (where p.method = 'cash'), 0)::text`.as('cash'),
        sql<string>`coalesce(sum(p.amount) filter (where p.method = 'card'), 0)::text`.as('card'),
        sql<string>`coalesce(sum(p.amount) filter (where p.method = 'ewallet'), 0)::text`.as('ewallet'),
        sql<string>`coalesce(sum(p.amount), 0)::text`.as('net'),
      ])
      .where('x.shiftId', 'in', ids)
      .groupBy('x.shiftId')
      .execute();
    const byShift = new Map(stats.map((s) => [s.shiftId, s]));

    const fix = (v: string, currency: string) => fromMinor(toMinor(v, currency), currency); // "549.000" -> "549.00"
    const dtos = rows.map((r): ShiftDto => {
      const s = byShift.get(r.id);
      return {
        id: r.id,
        status: r.status,
        location: { id: r.locationId, code: r.locationCode, nameEn: r.locationNameEn, nameAr: r.locationNameAr },
        device: { id: r.deviceId, code: r.deviceCode, name: r.deviceName },
        openedBy: { id: r.openedById, fullName: r.openedByName },
        closedBy: r.closedById ? { id: r.closedById, fullName: r.closedByName ?? '' } : null,
        currency: r.currency,
        openedAt: r.openedAt.toISOString(),
        closedAt: r.closedAt?.toISOString() ?? null,
        openingFloat: fix(r.openingFloat, r.currency),
        expectedCash: r.expectedCash === null ? null : fix(r.expectedCash, r.currency),
        countedCash: r.countedCash === null ? null : fix(r.countedCash, r.currency),
        variance: r.variance === null ? null : fix(r.variance, r.currency),
        closeNote: r.closeNote,
        salesCount: s?.salesCount ?? 0,
        byMethod: {
          cash: fix(s?.cash ?? '0', r.currency),
          card: fix(s?.card ?? '0', r.currency),
          ewallet: fix(s?.ewallet ?? '0', r.currency),
        },
        netSales: fix(s?.net ?? '0', r.currency),
      };
    });
    const order = new Map(ids.map((id, i) => [id, i]));
    return dtos.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  private async payments(shiftId: string): Promise<{ method: PaymentMethod; amount: string }[]> {
    return this.tenantDb
      .db()
      .selectFrom('salePayments as p')
      .innerJoin('sales as x', 'x.id', 'p.saleId')
      .select(['p.method', 'p.amount'])
      .where('x.shiftId', '=', shiftId)
      .execute();
  }

  private async cashierAt(userId: string, locationId: string): Promise<{ mayManageShifts: boolean } | null> {
    const user = await this.tenantDb.db().selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst();
    if (!user) return null;
    const grants = await this.access.load(userId);
    return { mayManageShifts: grants.canAt('shifts.manage', locationId) };
  }
}
