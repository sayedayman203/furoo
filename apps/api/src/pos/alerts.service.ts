import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ERROR_CODES, listQuerySchema, POS_ALERT_TYPES, type Paginated, type PosAlertDto, type PosAlertType } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { AuditService } from '../audit/audit.service';

export interface RaiseAlert {
  type: PosAlertType;
  locationId: string;
  deviceId?: string | null;
  refType?: string;
  refId?: string;
  details?: Record<string, unknown>;
}

/** M3: stock exceptions are also visible to people who look after stock (inventory.view). */
export const INVENTORY_ALERT_TYPES: readonly PosAlertType[] = [
  'negative_stock',
  'reserved_stock_sold',
  'transfer_discrepancy',
  'receipt_discrepancy',
  'reservation_expired',
];

/** M4: cash exceptions are also visible to people who look after the cashbox (cashbox.view). */
export const CASH_ALERT_TYPES: readonly PosAlertType[] = ['cashbox_shortage', 'remittance_discrepancy', 'expense_over_limit'];

export const alertQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  type: z.enum(POS_ALERT_TYPES).optional(),
  open: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type AlertQuery = z.infer<typeof alertQuerySchema>;

/**
 * Exceptions the branch manager should look at (SRS FR-OFF-05, FR-REP-04):
 * the till never blocks a sale that already happened, it reports it here.
 */
@Injectable()
export class AlertsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async raise(a: RaiseAlert): Promise<void> {
    const { tenantId, trx } = this.tenantDb.context();
    await trx
      .insertInto('posAlerts')
      .values({
        tenantId,
        locationId: a.locationId,
        deviceId: a.deviceId ?? null,
        type: a.type,
        refType: a.refType ?? null,
        refId: a.refId ?? null,
        details: JSON.stringify(a.details ?? {}),
      })
      .execute();
  }

  async list(q: AlertQuery): Promise<Paginated<PosAlertDto>> {
    const grants = this.access.current();
    const scope = grants.locationsFor('pos.monitor');
    const invScope = grants.locationsFor('inventory.view');
    const cashScope = grants.locationsFor('cashbox.view');
    const none = (s: 'all' | string[]) => s !== 'all' && !s.length;
    if (none(scope) && none(invScope) && none(cashScope))
      throw AppError.forbidden(ERROR_CODES.PERMISSION_DENIED, 'Missing permission: pos.monitor', { permission: 'pos.monitor' });
    let base = this.tenantDb.db().selectFrom('posAlerts as a').innerJoin('locations as l', 'l.id', 'a.locationId');
    if (scope !== 'all') {
      base = base.where((eb) => {
        const ors = [];
        if (scope.length) ors.push(eb('a.locationId', 'in', scope));
        if (invScope === 'all') ors.push(eb('a.type', 'in', [...INVENTORY_ALERT_TYPES]));
        else if (invScope.length) ors.push(eb.and([eb('a.type', 'in', [...INVENTORY_ALERT_TYPES]), eb('a.locationId', 'in', invScope)]));
        if (cashScope === 'all') ors.push(eb('a.type', 'in', [...CASH_ALERT_TYPES]));
        else if (cashScope.length) ors.push(eb.and([eb('a.type', 'in', [...CASH_ALERT_TYPES]), eb('a.locationId', 'in', cashScope)]));
        return eb.or(ors);
      });
    }
    if (q.locationId) base = base.where('a.locationId', '=', q.locationId);
    if (q.type) base = base.where('a.type', '=', q.type);
    if (q.open !== undefined) base = base.where('a.resolvedAt', q.open ? 'is' : 'is not', null);

    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select([
          'a.id',
          'a.type',
          'a.deviceId',
          'a.refType',
          'a.refId',
          'a.details',
          'a.createdAt',
          'a.resolvedAt',
          'l.id as lid',
          'l.code',
          'l.nameEn',
          'l.nameAr',
        ])
        .orderBy('a.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        type: r.type as PosAlertType,
        location: { id: r.lid, code: r.code, nameEn: r.nameEn, nameAr: r.nameAr },
        deviceId: r.deviceId,
        refType: r.refType,
        refId: r.refId,
        details: r.details,
        createdAt: r.createdAt.toISOString(),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
      })),
    };
  }

  async resolve(id: string): Promise<void> {
    const db = this.tenantDb.db();
    const alert = await db.selectFrom('posAlerts').select(['id', 'locationId', 'type', 'resolvedAt']).where('id', '=', id).executeTakeFirst();
    if (!alert) throw AppError.notFound('Alert');
    if (INVENTORY_ALERT_TYPES.includes(alert.type as PosAlertType)) this.access.assertAt(alert.locationId, 'pos.monitor', 'inventory.view');
    else if (CASH_ALERT_TYPES.includes(alert.type as PosAlertType)) this.access.assertAt(alert.locationId, 'pos.monitor', 'cashbox.view');
    else this.access.assertAt(alert.locationId, 'pos.monitor');
    if (alert.resolvedAt) return;
    const { userId } = this.tenantDb.context();
    await db.updateTable('posAlerts').set({ resolvedAt: new Date(), resolvedBy: userId }).where('id', '=', id).execute();
    await this.audit.record({ action: 'pos_alert.resolve', entityType: 'pos_alert', entityId: id, locationId: alert.locationId });
  }
}
