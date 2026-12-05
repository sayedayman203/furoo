import { HttpStatus, Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  checkExpenseLimits,
  ERROR_CODES,
  fromMinor,
  RECEIPT_CONTENT_TYPES,
  RECEIPT_MAX_BYTES,
  toMinor,
  type CreateExpenseInput,
  type ExpenseCategoryDto,
  type ExpenseCategoryInput,
  type ExpenseDto,
  type ExpenseLimitDto,
  type ExpenseLimitInput,
  type ExpenseQuery,
  type ExpenseStatus,
  type Paginated,
  type UpdateExpenseInput,
  type WorkflowStageDef,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { docNumber, RefsService } from '../inventory/refs.service';
import { scopeOf } from '../inventory/scope';
import { WorkflowService } from '../inventory/workflow.service';
import { AlertsService } from '../pos/alerts.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { FileStorage } from '../storage/file-storage';
import { CountersService } from '../tenancy/counters.service';
import { CASH_VIEW_PERMS, CashboxService } from './cashbox.service';

/** The stage added when an expense breaks a branch limit and no configured stage applies. */
const OVER_LIMIT_STAGE: WorkflowStageDef = {
  nameEn: 'Above branch limit',
  nameAr: 'فوق حد الفرع',
  permission: 'expenses.approve',
  roleId: null,
  side: 'location',
  minQty: null,
  minValue: null,
  valueCurrency: null,
};

export interface UploadedReceipt {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * Branch expenses paid from the cashbox (SRS 6.2).
 *
 *   record ──► approval round (configured amount thresholds; a branch-limit
 *              breach forces an `expenses.approve` stage) ──► paid
 *                 ├─return──► returned (edit, resubmit = new round)
 *                 └─reject──► rejected
 *
 * Paying = one `expense` movement out of the branch's open cashbox period;
 * the payment is refused when the box does not hold the cash. Paid, rejected
 * and cancelled expenses are frozen by a database trigger.
 */
@Injectable()
export class ExpensesService implements OnModuleInit {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly counters: CountersService,
    private readonly alerts: AlertsService,
    private readonly settings: SettingsService,
    private readonly workflow: WorkflowService,
    private readonly cashbox: CashboxService,
    @Inject(FileStorage) private readonly storage: FileStorage,
  ) {}

  onModuleInit(): void {
    this.workflow.register('expense', {
      onApproved: (id) => this.pay(id),
      onRejected: async (id) => this.setStatus(id, 'rejected'),
      onReturned: async (id) => this.setStatus(id, 'returned'),
    });
  }

  // ------------------------------------------------------------ categories & limits

  async categories(): Promise<ExpenseCategoryDto[]> {
    return this.tenantDb.db().selectFrom('expenseCategories').select(['id', 'nameEn', 'nameAr', 'isActive']).orderBy('nameEn').execute();
  }

  async createCategory(input: ExpenseCategoryInput): Promise<ExpenseCategoryDto> {
    const { tenantId } = this.tenantDb.context();
    const row = await this.tenantDb
      .db()
      .insertInto('expenseCategories')
      .values({ tenantId, ...input })
      .returning(['id', 'nameEn', 'nameAr', 'isActive'])
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'expense_category.create', entityType: 'expense_category', entityId: row.id, after: row });
    return row;
  }

  async updateCategory(id: string, input: Partial<ExpenseCategoryInput>): Promise<ExpenseCategoryDto> {
    const row = await this.tenantDb
      .db()
      .updateTable('expenseCategories')
      .set(input)
      .where('id', '=', id)
      .returning(['id', 'nameEn', 'nameAr', 'isActive'])
      .executeTakeFirst();
    if (!row) throw AppError.notFound('Expense category');
    await this.audit.record({ action: 'expense_category.update', entityType: 'expense_category', entityId: id, after: row });
    return row;
  }

  async limits(): Promise<ExpenseLimitDto[]> {
    const all = this.access.current().has('settings.manage') ? 'all' : scopeOf(this.access, CASH_VIEW_PERMS);
    let q = this.tenantDb
      .db()
      .selectFrom('locations as l')
      .leftJoin('expenseLimits as x', 'x.locationId', 'l.id')
      .select(['l.id', 'l.code', 'l.nameEn', 'l.nameAr', 'l.type', 'l.currency', 'l.timezone', 'x.perExpense', 'x.monthly'])
      .where('l.type', '=', 'branch')
      .where('l.isActive', '=', true);
    if (all !== 'all') {
      if (!all.length) return [];
      q = q.where('l.id', 'in', all);
    }
    const rows = await q.orderBy('l.code').execute();
    const spent = await this.monthSpent(rows.map((r) => r.id));
    return rows.map((r) => ({
      location: RefsService.loc(r),
      currency: r.currency!,
      perExpense: r.perExpense === null ? null : fromMinor(toMinor(r.perExpense, r.currency!), r.currency!),
      monthly: r.monthly === null ? null : fromMinor(toMinor(r.monthly, r.currency!), r.currency!),
      monthSpent: fromMinor(toMinor(spent.get(r.id) ?? '0', r.currency!), r.currency!),
    }));
  }

  async putLimit(locationId: string, input: ExpenseLimitInput): Promise<ExpenseLimitDto> {
    const loc = await this.refs.location(locationId);
    if (loc.type !== 'branch') throw AppError.forbidden(ERROR_CODES.NOT_A_BRANCH, 'Expense limits are set per branch');
    const { tenantId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    if (input.perExpense === null && input.monthly === null) await db.deleteFrom('expenseLimits').where('locationId', '=', locationId).execute();
    else
      await db
        .insertInto('expenseLimits')
        .values({ tenantId, locationId, perExpense: input.perExpense, monthly: input.monthly })
        .onConflict((oc) => oc.columns(['tenantId', 'locationId']).doUpdateSet({ perExpense: input.perExpense, monthly: input.monthly }))
        .execute();
    await this.audit.record({ action: 'expense_limit.update', entityType: 'location', entityId: locationId, locationId, after: input });
    return (await this.limits()).find((l) => l.location.id === locationId)!;
  }

  /** Paid + waiting expenses of the current calendar month (each branch's own time zone). */
  private async monthSpent(locationIds: string[], excludeId?: string): Promise<Map<string, string>> {
    if (!locationIds.length) return new Map();
    let q = this.tenantDb
      .db()
      .selectFrom('expenses as e')
      .innerJoin('locations as l', 'l.id', 'e.locationId')
      .select((eb) => ['e.locationId', eb.fn.sum<string>('e.amount').as('total')])
      .where('e.locationId', 'in', locationIds)
      .where('e.status', 'in', ['paid', 'pending_approval'])
      .where(sql<boolean>`date_trunc('month', e.spent_on) = date_trunc('month', (now() at time zone l.timezone)::date)`);
    if (excludeId) q = q.where('e.id', '<>', excludeId);
    const rows = await q.groupBy('e.locationId').execute();
    return new Map(rows.map((r) => [r.locationId, String(r.total)]));
  }

  // ------------------------------------------------------------ lifecycle

  async create(input: CreateExpenseInput, receipt?: UploadedReceipt): Promise<ExpenseDto> {
    this.access.assertAt(input.locationId, 'expenses.record');
    const loc = await this.refs.location(input.locationId);
    if (loc.type !== 'branch' || !loc.currency) throw AppError.forbidden(ERROR_CODES.NOT_A_BRANCH, 'Expenses are paid from a branch cashbox');
    await this.requireCategory(input.categoryId);
    const settings = await this.settings.get();
    if (settings.cash.receiptRequired && !receipt)
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.RECEIPT_REQUIRED, 'A receipt photo is required');
    const amount = fromMinor(toMinor(input.amount, loc.currency), loc.currency);

    const { tenantId, userId } = this.tenantDb.context();
    const number = docNumber('EX', await this.counters.next('doc.expense'));
    const today = await this.branchToday(loc.timezone);
    const row = await this.tenantDb
      .db()
      .insertInto('expenses')
      .values({
        tenantId,
        number,
        locationId: input.locationId,
        categoryId: input.categoryId,
        currency: loc.currency,
        amount,
        description: input.description,
        payee: input.payee ?? null,
        spentOn: input.spentOn ?? today,
        requestedBy: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (receipt) await this.storeReceipt(row.id, receipt);
    await this.audit.record({
      action: 'expense.create',
      entityType: 'expense',
      entityId: row.id,
      locationId: input.locationId,
      after: { number, amount, currency: loc.currency },
    });
    await this.submit(row.id);
    return this.get(row.id);
  }

  /** Opens an approval round (or pays at once when nothing needs approving). */
  private async submit(id: string): Promise<void> {
    const e = await this.lock(id);
    const loc = await this.refs.location(e.locationId);
    const limit = await this.tenantDb
      .db()
      .selectFrom('expenseLimits')
      .select(['perExpense', 'monthly'])
      .where('locationId', '=', e.locationId)
      .executeTakeFirst();
    const month = (await this.monthSpent([e.locationId], id)).get(e.locationId) ?? '0';
    const check = checkExpenseLimits(e.amount, month, limit ?? null, e.currency);
    await this.tenantDb
      .db()
      .updateTable('expenses')
      .set({ overPerExpense: check.overPerExpense, overMonthly: check.overMonthly, status: 'pending_approval' })
      .where('id', '=', id)
      .execute();
    const over = check.overPerExpense || check.overMonthly;
    if (over) {
      await this.alerts.raise({
        type: 'expense_over_limit',
        locationId: e.locationId,
        refType: 'expense',
        refId: id,
        details: {
          number: e.number,
          amount: e.amount,
          currency: e.currency,
          perExpense: limit?.perExpense ?? null,
          monthly: limit?.monthly ?? null,
          monthTotal: check.monthTotal,
          overPerExpense: check.overPerExpense,
          overMonthly: check.overMonthly,
        },
      });
    }
    await this.workflow.start({
      process: 'expense',
      documentId: id,
      documentNumber: e.number,
      homeLocationId: e.locationId,
      sides: { location: e.locationId },
      amount: { value: e.amount, currency: e.currency },
      requiredStage: over ? OVER_LIMIT_STAGE : undefined,
      summary: `${loc.code}: ${e.amount} ${e.currency} - ${e.description.slice(0, 60)}`,
    });
  }

  async update(id: string, input: UpdateExpenseInput): Promise<ExpenseDto> {
    const e = await this.lock(id);
    this.access.assertAt(e.locationId, 'expenses.record');
    if (e.status !== 'returned') throw AppError.invalidState(`A ${e.status} expense cannot be edited`);
    if (input.categoryId) await this.requireCategory(input.categoryId);
    const patch = {
      ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      ...(input.amount ? { amount: fromMinor(toMinor(input.amount, e.currency), e.currency) } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(input.payee !== undefined ? { payee: input.payee || null } : {}),
      ...(input.spentOn ? { spentOn: input.spentOn } : {}),
    };
    if (Object.keys(patch).length) await this.tenantDb.db().updateTable('expenses').set(patch).where('id', '=', id).execute();
    await this.audit.record({ action: 'expense.update', entityType: 'expense', entityId: id, locationId: e.locationId, after: patch });
    return this.get(id);
  }

  async resubmit(id: string): Promise<ExpenseDto> {
    const e = await this.lock(id);
    this.access.assertAt(e.locationId, 'expenses.record');
    if (e.status !== 'returned') throw AppError.invalidState(`A ${e.status} expense cannot be resubmitted`);
    await this.submit(id);
    return this.get(id);
  }

  async cancel(id: string): Promise<ExpenseDto> {
    const e = await this.lock(id);
    this.access.assertAt(e.locationId, 'expenses.record', 'expenses.approve');
    if (!['pending_approval', 'returned'].includes(e.status)) throw AppError.invalidState(`A ${e.status} expense cannot be cancelled`);
    if (e.status === 'pending_approval') await this.workflow.cancelPending(id);
    await this.setStatus(id, 'cancelled');
    await this.audit.record({ action: 'expense.cancel', entityType: 'expense', entityId: id, locationId: e.locationId });
    return this.get(id);
  }

  private async pay(id: string): Promise<void> {
    const e = await this.lock(id);
    if ((await this.settings.get()).cash.receiptRequired && !e.receiptKey) {
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.RECEIPT_REQUIRED, 'Attach the receipt photo before the expense is paid');
    }
    const periodId = await this.cashbox.payOut(e.locationId, e.amount, { type: 'expense', id, number: e.number });
    await this.tenantDb.db().updateTable('expenses').set({ status: 'paid', paidAt: new Date(), periodId }).where('id', '=', id).execute();
    await this.audit.record({
      action: 'expense.pay',
      entityType: 'expense',
      entityId: id,
      locationId: e.locationId,
      after: { periodId, amount: e.amount },
    });
  }

  // ------------------------------------------------------------ receipts

  async attachReceipt(id: string, file: UploadedReceipt): Promise<ExpenseDto> {
    const e = await this.lock(id);
    this.access.assertAt(e.locationId, 'expenses.record');
    if (!['pending_approval', 'returned'].includes(e.status)) throw AppError.invalidState(`A ${e.status} expense is final`);
    const old = e.receiptKey;
    await this.storeReceipt(id, file);
    if (old) await this.storage.delete(old);
    return this.get(id);
  }

  private async storeReceipt(id: string, file: UploadedReceipt): Promise<void> {
    if (!(RECEIPT_CONTENT_TYPES as readonly string[]).includes(file.mimetype)) {
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'The receipt must be a JPEG, PNG, WebP or PDF file');
    }
    if (file.size > RECEIPT_MAX_BYTES)
      throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, 'The receipt file is larger than 5 MB');
    const { tenantId } = this.tenantDb.context();
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[file.mimetype];
    const key = `${tenantId}/expenses/${id}/${randomUUID()}.${ext}`;
    await this.storage.put(key, file.buffer);
    const name = file.originalname.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || `receipt.${ext}`;
    await this.tenantDb
      .db()
      .updateTable('expenses')
      .set({ receiptKey: key, receiptName: name, receiptType: file.mimetype, receiptSize: file.size })
      .where('id', '=', id)
      .execute();
  }

  async receipt(id: string): Promise<{ data: Buffer; contentType: string; fileName: string }> {
    const e = await this.tenantDb.db().selectFrom('expenses').selectAll().where('id', '=', id).executeTakeFirst();
    if (!e) throw AppError.notFound('Expense');
    this.access.assertAt(e.locationId, ...CASH_VIEW_PERMS);
    if (!e.receiptKey) throw AppError.notFound('Receipt');
    return {
      data: await this.storage.get(e.receiptKey),
      contentType: e.receiptType ?? 'application/octet-stream',
      fileName: e.receiptName ?? 'receipt',
    };
  }

  // ------------------------------------------------------------ reads

  async list(q: ExpenseQuery): Promise<Paginated<ExpenseDto>> {
    const scope = scopeOf(this.access, CASH_VIEW_PERMS);
    let base = this.tenantDb.db().selectFrom('expenses as e');
    if (scope !== 'all') {
      if (!scope.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      base = base.where('e.locationId', 'in', scope);
    }
    if (q.locationId) base = base.where('e.locationId', '=', q.locationId);
    if (q.status) base = base.where('e.status', '=', q.status as ExpenseStatus);
    if (q.categoryId) base = base.where('e.categoryId', '=', q.categoryId);
    if (q.from) base = base.where('e.spentOn', '>=', q.from);
    if (q.to) base = base.where('e.spentOn', '<=', q.to);
    if (q.search) base = base.where((eb) => eb.or([eb('e.number', 'ilike', `%${q.search}%`), eb('e.description', 'ilike', `%${q.search}%`)]));
    const [{ total }, rows] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select('e.id')
        .orderBy('e.createdAt', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    return { items: await this.dtos(rows.map((r) => r.id)), total: Number(total), page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<ExpenseDto> {
    const [dto] = await this.dtos([id], true);
    if (!dto) throw AppError.notFound('Expense');
    this.access.assertAt(dto.location.id, ...CASH_VIEW_PERMS);
    return dto;
  }

  private async dtos(ids: string[], withApprovals = false): Promise<ExpenseDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const rows = await db
      .selectFrom('expenses as e')
      .innerJoin('expenseCategories as c', 'c.id', 'e.categoryId')
      .selectAll('e')
      .select(['c.nameEn as catEn', 'c.nameAr as catAr', 'c.isActive as catActive'])
      .where('e.id', 'in', ids)
      .execute();
    const locs = await this.refs.locations(rows.map((r) => r.locationId));
    const users = await this.refs.users(rows.map((r) => r.requestedBy));
    const order = new Map(ids.map((id, i) => [id, i]));
    const out: ExpenseDto[] = [];
    for (const r of rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!)) {
      out.push({
        id: r.id,
        number: r.number,
        location: RefsService.loc(locs.get(r.locationId)!),
        category: { id: r.categoryId, nameEn: r.catEn, nameAr: r.catAr, isActive: r.catActive },
        currency: r.currency,
        amount: fromMinor(toMinor(r.amount, r.currency), r.currency),
        description: r.description,
        payee: r.payee,
        spentOn: r.spentOn,
        status: r.status,
        overLimit: { perExpense: r.overPerExpense, monthly: r.overMonthly },
        hasReceipt: !!r.receiptKey,
        receiptName: r.receiptName,
        paidAt: r.paidAt?.toISOString() ?? null,
        periodId: r.periodId,
        requestedBy: r.requestedBy ? (users.get(r.requestedBy) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        ...(withApprovals ? { approvals: await this.workflow.forDocument(r.id) } : {}),
      });
    }
    return out;
  }

  // ------------------------------------------------------------ internals

  private async lock(id: string) {
    const e = await this.tenantDb.db().selectFrom('expenses').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!e) throw AppError.notFound('Expense');
    return e;
  }

  private async setStatus(id: string, status: ExpenseStatus): Promise<void> {
    await this.tenantDb.db().updateTable('expenses').set({ status }).where('id', '=', id).execute();
  }

  private async requireCategory(id: string): Promise<void> {
    const c = await this.tenantDb.db().selectFrom('expenseCategories').select('isActive').where('id', '=', id).executeTakeFirst();
    if (!c || !c.isActive) throw AppError.notFound('Expense category');
  }

  private async branchToday(tz: string): Promise<string> {
    const { rows } = await sql<{ d: string }>`select to_char((now() at time zone ${tz})::date, 'YYYY-MM-DD') as d`.execute(this.tenantDb.db());
    return rows[0]!.d;
  }
}
