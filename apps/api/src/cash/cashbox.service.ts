import { HttpStatus, Injectable, OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import {
  CashboxMathError,
  closePeriod,
  ERROR_CODES,
  fromMinor,
  remittanceDifference,
  shiftCashToCashbox,
  toMinor,
  type CashboxDto,
  type CashboxMovementDto,
  type CashboxPeriodDto,
  type CashListQuery,
  type ClosePeriodInput,
  type ConfirmRemittanceInput,
  type LocRef,
  type Paginated,
  type PermissionCode,
  type RemittanceDto,
  type RemittanceStatus,
  type ResubmitRemittanceInput,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { docNumber, RefsService } from '../inventory/refs.service';
import { scopeOf } from '../inventory/scope';
import { WorkflowService } from '../inventory/workflow.service';
import { AlertsService } from '../pos/alerts.service';
import { ShiftsService } from '../pos/shifts.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { CountersService } from '../tenancy/counters.service';

/** Who may SEE a branch cashbox. */
export const CASH_VIEW_PERMS: PermissionCode[] = ['cashbox.view', 'cashbox.remit', 'cashbox.approve', 'expenses.record', 'expenses.approve'];

type PeriodRow = {
  id: string;
  number: string;
  locationId: string;
  currency: string;
  status: 'open' | 'closed';
  openingBalance: string;
  openedAt: Date;
};

/**
 * Branch cashbox (SRS 6.1).
 *
 *   shift closes ──► +cash (counted - float)  ┐
 *   expense paid ──► -amount                  ├─ movements of the OPEN period
 *   remittance rejected/cancelled ──► +amount ┘
 *
 *   close & remit: count the box -> count_variance (+/-) and remittance (-)
 *   in the closing period; the rest is carried over as the `opening` of the
 *   next period, which opens at once. Expected cash is always the sum of the
 *   period's movements (append-only ledger).
 *
 *   remittance: pending_approval ──approve──► in_transit ──confirm──► received
 *                     │ └─return──► returned ──resubmit──┘(new round)
 *                     └─reject / cancel──► cash goes back into the open period
 */
@Injectable()
export class CashboxService implements OnModuleInit {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly alerts: AlertsService,
    private readonly settings: SettingsService,
    private readonly workflow: WorkflowService,
    private readonly shifts: ShiftsService,
  ) {}

  onModuleInit(): void {
    this.shifts.onClosed((s) => this.collectShift(s));
    this.workflow.register('remittance', {
      onApproved: async (id) => this.setRemittanceStatus(id, 'in_transit'),
      onRejected: async (id, comment) => this.returnCash(id, 'rejected', comment),
      onReturned: async (id) => this.setRemittanceStatus(id, 'returned'),
    });
  }

  // ------------------------------------------------------------ ledger primitives

  /** The branch's open period, opened on demand (carrying over the last count). Locked for the transaction. */
  async ensureOpenPeriod(locationId: string): Promise<PeriodRow> {
    const db = this.tenantDb.db();
    const found = await this.openPeriod(locationId, true);
    if (found) return found;
    const loc = await this.refs.location(locationId);
    if (loc.type !== 'branch' || !loc.currency) throw AppError.forbidden(ERROR_CODES.NOT_A_BRANCH, 'Only branches have a cashbox');
    const { tenantId, userId } = this.tenantDb.context();
    const last = await db
      .selectFrom('cashboxPeriods')
      .select('carriedOver')
      .where('locationId', '=', locationId)
      .where('status', '=', 'closed')
      .orderBy('closedAt', 'desc')
      .limit(1)
      .executeTakeFirst();
    const opening = last?.carriedOver ?? '0';
    const number = docNumber('CB', await this.counters.next('doc.cashbox_period'));
    const created = await db
      .insertInto('cashboxPeriods')
      .values({ tenantId, number, locationId, currency: loc.currency, openingBalance: opening })
      .onConflict((oc) => oc.columns(['tenantId', 'locationId']).where('status', '=', 'open').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (created) {
      await db
        .insertInto('cashboxMovements')
        .values({ tenantId, periodId: created.id, locationId, currency: loc.currency, kind: 'opening', amount: opening, userId })
        .execute();
    }
    return (await this.openPeriod(locationId, true))!;
  }

  private async openPeriod(locationId: string, lock = false): Promise<PeriodRow | undefined> {
    let q = this.tenantDb
      .db()
      .selectFrom('cashboxPeriods')
      .select(['id', 'number', 'locationId', 'currency', 'status', 'openingBalance', 'openedAt'])
      .where('locationId', '=', locationId)
      .where('status', '=', 'open');
    if (lock) q = q.forUpdate();
    return q.executeTakeFirst();
  }

  async balance(periodId: string): Promise<string> {
    const r = await this.tenantDb
      .db()
      .selectFrom('cashboxMovements')
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('amount'), sql<string>`0`).as('total'))
      .where('periodId', '=', periodId)
      .executeTakeFirstOrThrow();
    return String(r.total);
  }

  private async move(period: PeriodRow, kind: CashboxMovementDto['kind'], amount: string, ref?: { type: string; id: string }, note?: string | null) {
    const { tenantId, userId } = this.tenantDb.context();
    await this.tenantDb
      .db()
      .insertInto('cashboxMovements')
      .values({
        tenantId,
        periodId: period.id,
        locationId: period.locationId,
        currency: period.currency,
        kind,
        amount,
        refType: ref?.type ?? null,
        refId: ref?.id ?? null,
        note: note ?? null,
        userId,
      })
      .execute();
  }

  /** Shift close hook: the drawer's cash (minus the float that stays) goes into the box. Idempotent per shift. */
  async collectShift(s: {
    id: string;
    locationId: string;
    currency: string;
    openingFloat: string;
    countedCash: string;
    closedBy: string;
  }): Promise<void> {
    const period = await this.ensureOpenPeriod(s.locationId);
    const amount = shiftCashToCashbox(s.countedCash, s.openingFloat, s.currency);
    const { tenantId } = this.tenantDb.context();
    await this.tenantDb
      .db()
      .insertInto('cashboxMovements')
      .values({
        tenantId,
        periodId: period.id,
        locationId: s.locationId,
        currency: period.currency,
        kind: 'shift_close',
        amount,
        refType: 'shift',
        refId: s.id,
        userId: s.closedBy,
      })
      .onConflict((oc) => oc.columns(['tenantId', 'refId']).where('kind', '=', 'shift_close').doNothing())
      .execute();
  }

  /** Expense payment out of the branch's open period. Returns the period id. */
  async payOut(locationId: string, amount: string, ref: { type: string; id: string; number: string }): Promise<string> {
    const period = await this.ensureOpenPeriod(locationId);
    const balance = await this.balance(period.id);
    if (toMinor(balance, period.currency) < toMinor(amount, period.currency)) {
      throw new AppError(
        HttpStatus.CONFLICT,
        ERROR_CODES.INSUFFICIENT_CASH,
        `The cashbox holds ${balance} ${period.currency}, not enough to pay ${amount}`,
        {
          balance,
          amount,
          currency: period.currency,
        },
      );
    }
    await this.move(period, 'expense', fromMinor(-toMinor(amount, period.currency), period.currency), ref, ref.number);
    return period.id;
  }

  // ------------------------------------------------------------ close & remit

  async close(locationId: string, input: ClosePeriodInput): Promise<{ period: CashboxPeriodDto; remittance: RemittanceDto }> {
    this.access.assertAt(locationId, 'cashbox.remit');
    const period = await this.ensureOpenPeriod(locationId);
    const db = this.tenantDb.db();
    const expected = await this.balance(period.id);
    let math;
    try {
      math = closePeriod({ expected, counted: input.countedCash, remit: input.remitAmount, currency: period.currency });
    } catch (e) {
      if (e instanceof CashboxMathError) throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, e.message, { code: e.code });
      throw e;
    }
    if (toMinor(math.remitted, period.currency) <= 0)
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'The remittance amount must be positive');

    const { tenantId, userId } = this.tenantDb.context();
    const number = docNumber('RM', await this.counters.next('doc.remittance'));
    const rem = await db
      .insertInto('remittances')
      .values({
        tenantId,
        number,
        locationId,
        periodId: period.id,
        currency: period.currency,
        amount: math.remitted,
        destination: input.destination,
        reference: input.reference ?? null,
        note: input.note ?? null,
        requestedBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    if (toMinor(math.variance, period.currency) !== 0) await this.move(period, 'count_variance', math.variance, undefined, input.note ?? null);
    await this.move(
      period,
      'remittance',
      fromMinor(-toMinor(math.remitted, period.currency), period.currency),
      { type: 'remittance', id: rem.id },
      number,
    );
    await db
      .updateTable('cashboxPeriods')
      .set({
        status: 'closed',
        closedAt: new Date(),
        closedBy: userId,
        expectedCash: math.expected,
        countedCash: math.counted,
        variance: math.variance,
        remitted: math.remitted,
        carriedOver: math.carriedOver,
        note: input.note ?? null,
      })
      .where('id', '=', period.id)
      .execute();
    await this.ensureOpenPeriod(locationId); // the next period starts with what stayed in the box

    const threshold = (await this.settings.get()).cash.shortageAlertAbove;
    if (Number(math.variance) < 0 && -Number(math.variance) > threshold) {
      await this.alerts.raise({
        type: 'cashbox_shortage',
        locationId,
        refType: 'cashbox_period',
        refId: period.id,
        details: { number: period.number, expected: math.expected, counted: math.counted, variance: math.variance, currency: period.currency },
      });
    }
    await this.audit.record({
      action: 'cashbox.close',
      entityType: 'cashbox_period',
      entityId: period.id,
      locationId,
      after: { number: period.number, ...math },
    });

    const loc = await this.refs.location(locationId);
    await this.workflow.start({
      process: 'remittance',
      documentId: rem.id,
      documentNumber: number,
      homeLocationId: locationId,
      sides: { location: locationId },
      amount: { value: math.remitted, currency: period.currency },
      summary: `${loc.code} → ${input.destination === 'bank' ? 'bank' : 'HQ'}: ${math.remitted} ${period.currency}`,
    });
    return { period: await this.period(period.id), remittance: await this.remittance(rem.id) };
  }

  // ------------------------------------------------------------ remittance lifecycle

  private async lockRemittance(id: string) {
    const r = await this.tenantDb.db().selectFrom('remittances').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!r) throw AppError.notFound('Remittance');
    return r;
  }

  private async setRemittanceStatus(id: string, status: RemittanceStatus): Promise<void> {
    await this.tenantDb.db().updateTable('remittances').set({ status }).where('id', '=', id).execute();
  }

  /** Rejected or cancelled: the cash never left, so it goes back into the branch's open period. */
  private async returnCash(id: string, status: 'rejected' | 'cancelled', comment: string | null): Promise<void> {
    const r = await this.lockRemittance(id);
    const period = await this.ensureOpenPeriod(r.locationId);
    await this.move(period, 'remittance_reversal', r.amount, { type: 'remittance', id }, comment ?? `${r.number} ${status}`);
    await this.setRemittanceStatus(id, status);
  }

  async resubmit(id: string, input: ResubmitRemittanceInput): Promise<RemittanceDto> {
    const r = await this.lockRemittance(id);
    this.access.assertAt(r.locationId, 'cashbox.remit');
    if (r.status !== 'returned') throw AppError.invalidState(`A ${r.status} remittance cannot be resubmitted`);
    await this.tenantDb
      .db()
      .updateTable('remittances')
      .set({ destination: input.destination, reference: input.reference ?? null, note: input.note ?? null, status: 'pending_approval' })
      .where('id', '=', id)
      .execute();
    const loc = await this.refs.location(r.locationId);
    await this.workflow.start({
      process: 'remittance',
      documentId: id,
      documentNumber: r.number,
      homeLocationId: r.locationId,
      sides: { location: r.locationId },
      amount: { value: r.amount, currency: r.currency },
      summary: `${loc.code} → ${input.destination === 'bank' ? 'bank' : 'HQ'}: ${r.amount} ${r.currency}`,
    });
    await this.audit.record({ action: 'remittance.resubmit', entityType: 'remittance', entityId: id, locationId: r.locationId, after: input });
    return this.remittance(id);
  }

  async cancel(id: string): Promise<RemittanceDto> {
    const r = await this.lockRemittance(id);
    this.access.assertAt(r.locationId, 'cashbox.remit');
    if (!['pending_approval', 'returned'].includes(r.status)) throw AppError.invalidState(`A ${r.status} remittance cannot be cancelled`);
    if (r.status === 'pending_approval') await this.workflow.cancelPending(id);
    await this.returnCash(id, 'cancelled', null);
    await this.audit.record({ action: 'remittance.cancel', entityType: 'remittance', entityId: id, locationId: r.locationId });
    return this.remittance(id);
  }

  /** Head office / bank confirms what actually arrived (FR-CASH-04). */
  async confirm(id: string, input: ConfirmRemittanceInput): Promise<RemittanceDto> {
    const r = await this.lockRemittance(id);
    if (!this.access.current().has('cashbox.confirm')) {
      throw AppError.forbidden(ERROR_CODES.PERMISSION_DENIED, 'Missing permission: cashbox.confirm', { permission: 'cashbox.confirm' });
    }
    if (r.status !== 'in_transit') throw AppError.invalidState(`A ${r.status} remittance cannot be confirmed`);
    const { userId } = this.tenantDb.context();
    if (r.requestedBy === userId && (await this.settings.get()).approvals.fourEyes) {
      throw AppError.forbidden(ERROR_CODES.SELF_APPROVAL, 'Four-eyes rule: the person who remitted cannot confirm the receipt');
    }
    const received = fromMinor(toMinor(input.receivedAmount, r.currency), r.currency);
    const diff = remittanceDifference(r.amount, received, r.currency);
    await this.tenantDb
      .db()
      .updateTable('remittances')
      .set({ status: 'received', receivedAmount: received, receivedBy: userId, receivedAt: new Date(), receivedNote: input.note ?? null })
      .where('id', '=', id)
      .execute();
    if (toMinor(diff, r.currency) !== 0) {
      await this.alerts.raise({
        type: 'remittance_discrepancy',
        locationId: r.locationId,
        refType: 'remittance',
        refId: id,
        details: { number: r.number, sent: r.amount, received, difference: diff, currency: r.currency },
      });
    }
    await this.audit.record({
      action: 'remittance.confirm',
      entityType: 'remittance',
      entityId: id,
      locationId: r.locationId,
      after: { received, difference: diff },
    });
    return this.remittance(id);
  }

  // ------------------------------------------------------------ reads

  private viewScope(): 'all' | string[] {
    return scopeOf(this.access, CASH_VIEW_PERMS);
  }

  private assertView(locationId: string): void {
    this.access.assertAt(locationId, ...CASH_VIEW_PERMS);
  }

  /** Every branch cashbox the user can see, with its live balance. */
  async cashboxes(): Promise<CashboxDto[]> {
    const scope = this.viewScope();
    if (scope !== 'all' && !scope.length) return [];
    let q = this.tenantDb
      .db()
      .selectFrom('locations')
      .select(['id', 'code', 'nameEn', 'nameAr', 'type', 'currency'])
      .where('type', '=', 'branch')
      .where('isActive', '=', true);
    if (scope !== 'all') q = q.where('id', 'in', scope);
    const locs = await q.orderBy('code').execute();
    if (!locs.length) return [];
    const ids = locs.map((l) => l.id);
    const db = this.tenantDb.db();
    const [open, lastClosed, pending] = await Promise.all([
      db
        .selectFrom('cashboxPeriods as p')
        .leftJoin('cashboxMovements as m', 'm.periodId', 'p.id')
        .select((eb) => ['p.id', 'p.locationId', eb.fn.coalesce(eb.fn.sum<string>('m.amount'), sql<string>`0`).as('balance')])
        .where('p.status', '=', 'open')
        .where('p.locationId', 'in', ids)
        .groupBy(['p.id', 'p.locationId'])
        .execute(),
      db
        .selectFrom('cashboxPeriods')
        .distinctOn('locationId')
        .select(['locationId', 'closedAt', 'variance'])
        .where('status', '=', 'closed')
        .where('locationId', 'in', ids)
        .orderBy('locationId')
        .orderBy('closedAt', 'desc')
        .execute(),
      db
        .selectFrom('remittances')
        .select((eb) => ['locationId', eb.fn.countAll<string>().as('n')])
        .where('status', 'in', ['pending_approval', 'returned', 'in_transit'])
        .where('locationId', 'in', ids)
        .groupBy('locationId')
        .execute(),
    ]);
    const openBy = new Map(open.map((o) => [o.locationId, o]));
    const closedBy = new Map(lastClosed.map((c) => [c.locationId, c]));
    const pendingBy = new Map(pending.map((p) => [p.locationId, Number(p.n)]));
    const periods = await this.periodDtos(open.map((o) => o.id));
    const periodBy = new Map(periods.map((p) => [p.location.id, p]));
    return locs.map((l) => ({
      location: RefsService.loc(l),
      currency: l.currency!,
      balance: fromMinor(toMinor(String(openBy.get(l.id)?.balance ?? '0'), l.currency!), l.currency!),
      openPeriod: periodBy.get(l.id) ?? null,
      lastClosedAt: closedBy.get(l.id)?.closedAt?.toISOString() ?? null,
      lastVariance: closedBy.get(l.id)?.variance ?? null,
      pendingRemittances: pendingBy.get(l.id) ?? 0,
    }));
  }

  async cashbox(locationId: string): Promise<CashboxDto & { openPeriod: CashboxPeriodDto | null }> {
    this.assertView(locationId);
    const loc = await this.refs.location(locationId);
    if (loc.type !== 'branch') throw AppError.forbidden(ERROR_CODES.NOT_A_BRANCH, 'Only branches have a cashbox');
    const box = (await this.cashboxes()).find((c) => c.location.id === locationId);
    if (!box) throw AppError.notFound('Cashbox');
    if (box.openPeriod) box.openPeriod = await this.period(box.openPeriod.id);
    return box;
  }

  async periods(q: CashListQuery): Promise<Paginated<CashboxPeriodDto>> {
    const scope = this.viewScope();
    let base = this.tenantDb.db().selectFrom('cashboxPeriods as p');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('p.locationId', 'in', scope);
    }
    if (q.locationId) base = base.where('p.locationId', '=', q.locationId);
    if (q.status === 'open' || q.status === 'closed') base = base.where('p.status', '=', q.status);
    if (q.search) base = base.where('p.number', 'ilike', `%${q.search}%`);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('p.id')
        .orderBy('p.openedAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.periodDtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async period(id: string): Promise<CashboxPeriodDto> {
    const [dto] = await this.periodDtos([id], true);
    if (!dto) throw AppError.notFound('Cashbox period');
    this.assertView(dto.location.id);
    return dto;
  }

  private async periodDtos(ids: string[], withMovements = false): Promise<CashboxPeriodDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [rows, sums, rems] = await Promise.all([
      db.selectFrom('cashboxPeriods').selectAll().where('id', 'in', ids).execute(),
      db
        .selectFrom('cashboxMovements')
        .select((eb) => [
          'periodId',
          eb.fn.coalesce(eb.fn.sum<string>('amount'), sql<string>`0`).as('balance'),
          sql<string>`coalesce(sum(amount) filter (where kind = 'shift_close'), 0)`.as('inflows'),
          sql<string>`coalesce(sum(amount) filter (where kind = 'expense'), 0)`.as('expenses'),
          sql<string>`count(*) filter (where kind = 'shift_close')`.as('shifts'),
        ])
        .where('periodId', 'in', ids)
        .groupBy('periodId')
        .execute(),
      db.selectFrom('remittances').select(['id', 'periodId']).where('periodId', 'in', ids).execute(),
    ]);
    const locs = await this.refs.locations(rows.map((r) => r.locationId));
    const users = await this.refs.users(rows.map((r) => r.closedBy));
    const sumBy = new Map(sums.map((s) => [s.periodId, s]));
    const remBy = new Map(rems.map((r) => [r.periodId, r.id]));
    const movements = withMovements ? await this.movements(ids) : new Map<string, CashboxMovementDto[]>();
    const order = new Map(ids.map((id, i) => [id, i]));
    return rows
      .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
      .map((r) => {
        const s = sumBy.get(r.id);
        const c = r.currency;
        const fmt = (v: string | null | undefined) => (v === null || v === undefined ? null : fromMinor(toMinor(String(v), c), c));
        const live = fmt(String(s?.balance ?? '0'))!;
        return {
          id: r.id,
          number: r.number,
          location: RefsService.loc(locs.get(r.locationId)! as LocRef),
          currency: c,
          status: r.status,
          openingBalance: fmt(r.openingBalance)!,
          expected: r.status === 'closed' ? fmt(r.expectedCash)! : live,
          inflows: fmt(String(s?.inflows ?? '0'))!,
          expenses: fmt(String(s?.expenses ?? '0'))!,
          shiftsClosed: Number(s?.shifts ?? 0),
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt?.toISOString() ?? null,
          countedCash: fmt(r.countedCash),
          variance: fmt(r.variance),
          remitted: fmt(r.remitted),
          carriedOver: fmt(r.carriedOver),
          closedBy: r.closedBy ? (users.get(r.closedBy) ?? null) : null,
          remittanceId: remBy.get(r.id) ?? null,
          ...(withMovements ? { movements: movements.get(r.id) ?? [] } : {}),
        };
      });
  }

  private async movements(periodIds: string[]): Promise<Map<string, CashboxMovementDto[]>> {
    const db = this.tenantDb.db();
    const rows = await db.selectFrom('cashboxMovements').selectAll().where('periodId', 'in', periodIds).orderBy('id').execute();
    const users = await this.refs.users(rows.map((r) => r.userId));
    const refIds = rows.filter((r) => r.refId).map((r) => r.refId!);
    const numbers = new Map<string, string>();
    if (refIds.length) {
      const [rems, exps] = await Promise.all([
        db.selectFrom('remittances').select(['id', 'number']).where('id', 'in', refIds).execute(),
        db.selectFrom('expenses').select(['id', 'number']).where('id', 'in', refIds).execute(),
      ]);
      for (const r of [...rems, ...exps]) numbers.set(r.id, r.number);
    }
    const out = new Map<string, CashboxMovementDto[]>();
    const running = new Map<string, number>();
    for (const r of rows) {
      const bal = (running.get(r.periodId) ?? 0) + toMinor(String(r.amount), r.currency);
      running.set(r.periodId, bal);
      const list = out.get(r.periodId) ?? [];
      list.push({
        id: String(r.id),
        kind: r.kind,
        amount: fromMinor(toMinor(String(r.amount), r.currency), r.currency),
        balance: fromMinor(bal, r.currency),
        refType: r.refType,
        refId: r.refId,
        refNumber: r.refId ? (numbers.get(r.refId) ?? null) : null,
        note: r.note,
        user: r.userId ? (users.get(r.userId) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
      });
      out.set(r.periodId, list);
    }
    return out;
  }

  async remittances(q: CashListQuery): Promise<Paginated<RemittanceDto>> {
    const grants = this.access.current();
    const scope = grants.has('cashbox.confirm') ? 'all' : this.viewScope();
    let base = this.tenantDb.db().selectFrom('remittances as r');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('r.locationId', 'in', scope);
    }
    if (q.locationId) base = base.where('r.locationId', '=', q.locationId);
    if (q.status) base = base.where('r.status', '=', q.status as RemittanceStatus);
    if (q.search) base = base.where('r.number', 'ilike', `%${q.search}%`);
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('r.id')
        .orderBy('r.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.remittanceDtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async remittance(id: string): Promise<RemittanceDto> {
    const [dto] = await this.remittanceDtos([id], true);
    if (!dto) throw AppError.notFound('Remittance');
    if (!this.access.current().has('cashbox.confirm')) this.assertView(dto.location.id);
    return dto;
  }

  private async remittanceDtos(ids: string[], withApprovals = false): Promise<RemittanceDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('remittances as r')
      .innerJoin('cashboxPeriods as p', 'p.id', 'r.periodId')
      .selectAll('r')
      .select('p.number as periodNumber')
      .where('r.id', 'in', ids)
      .execute();
    const locs = await this.refs.locations(rows.map((r) => r.locationId));
    const users = await this.refs.users(rows.flatMap((r) => [r.requestedBy, r.receivedBy]));
    const canConfirm = this.access.current().has('cashbox.confirm');
    const order = new Map(ids.map((id, i) => [id, i]));
    const out: RemittanceDto[] = [];
    for (const r of rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!)) {
      const c = r.currency;
      const fmt = (v: string) => fromMinor(toMinor(String(v), c), c);
      out.push({
        id: r.id,
        number: r.number,
        location: RefsService.loc(locs.get(r.locationId)!),
        periodId: r.periodId,
        periodNumber: r.periodNumber,
        currency: c,
        amount: fmt(r.amount),
        destination: r.destination,
        reference: r.reference,
        note: r.note,
        status: r.status,
        receivedAmount: r.receivedAmount === null ? null : fmt(r.receivedAmount),
        difference: r.receivedAmount === null ? null : remittanceDifference(fmt(r.amount), fmt(r.receivedAmount), c),
        receivedBy: r.receivedBy ? (users.get(r.receivedBy) ?? null) : null,
        receivedAt: r.receivedAt?.toISOString() ?? null,
        requestedBy: r.requestedBy ? (users.get(r.requestedBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        canConfirm: canConfirm && r.status === 'in_transit',
        ...(withApprovals ? { approvals: await this.workflow.forDocument(r.id) } : {}),
      });
    }
    return out;
  }
}
