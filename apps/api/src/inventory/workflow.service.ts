import { Injectable } from '@nestjs/common';
import {
  applicableStages,
  fromMinor,
  toMinor,
  ERROR_CODES,
  nextApprovalState,
  validateWorkflow,
  WORKFLOW_PROCESSES,
  type ApprovalRequestDto,
  type DecideApprovalInput,
  type InboxSummaryDto,
  type PermissionCode,
  type PutWorkflowInput,
  type StageSide,
  type WorkflowDto,
  type WorkflowProcess,
  type WorkflowStageDef,
} from '@mbr/shared';
import { HttpStatus } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { SettingsService } from '../settings/settings.service';
import { RefsService } from './refs.service';

/** A document asking for approval. */
export interface WorkflowSubject {
  process: WorkflowProcess;
  documentId: string;
  documentNumber: string;
  /** Where the document lives (lists, audit). */
  homeLocationId: string;
  /** Location of each stage side for this document. */
  sides: Partial<Record<StageSide, string>>;
  /** Lines used to measure thresholds (qty must be positive; for counts use |variance|). */
  lines?: { variantId: string; qty: number }[];
  /** Money documents (expenses, remittances) are measured by their amount instead. */
  amount?: { value: string; currency: string };
  /**
   * Used when NO configured stage applies but the document still needs a
   * decision (e.g. an expense above the branch limit).
   */
  requiredStage?: WorkflowStageDef;
  summary: string;
}

/** What a document type does when its approval round ends. */
export interface WorkflowHandler {
  onApproved(documentId: string, requestId: string): Promise<void>;
  onRejected(documentId: string, comment: string | null): Promise<void>;
  onReturned(documentId: string, comment: string | null): Promise<void>;
}

/** Roles the viewer holds (and where), plus the viewer's id when the four-eyes rule is on. */
type RoleCoverage = Map<string, 'all' | Set<string>> & { selfBlocked?: string };

/**
 * Generic multi-stage approval engine (SRS 3.3).
 *
 *  - The tenant's chain per process lives in `workflow_stages` (permission +
 *    optional role + which side's location + optional qty/value thresholds).
 *  - `start()` snapshots the stages that apply to THIS document into
 *    `approval_request_stages`; no applicable stage = approved at once.
 *  - `decide()` lets a user act on the current stage only if they hold the
 *    stage permission at the stage location (and the role, when set).
 *    approve -> next stage or done; reject (reason) -> closed; return
 *    (reason) -> back to the requester, who edits and resubmits, which opens a
 *    new round. Every step is an append-only `approval_actions` row + audit.
 *  - Document services register a handler, so the engine is reused unchanged
 *    by transfers, reservations and stock counts (and expenses in M4).
 */
@Injectable()
export class WorkflowService {
  private readonly handlers = new Map<WorkflowProcess, WorkflowHandler>();

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly refs: RefsService,
    private readonly settings: SettingsService,
  ) {}

  register(process: WorkflowProcess, handler: WorkflowHandler): void {
    this.handlers.set(process, handler);
  }

  // ------------------------------------------------------------ configuration

  async getAll(): Promise<WorkflowDto[]> {
    const rows = await this.tenantDb.db().selectFrom('workflowStages').selectAll().orderBy('process').orderBy('stageNo').execute();
    return WORKFLOW_PROCESSES.map((process) => ({
      process,
      stages: rows
        .filter((r) => r.process === process)
        .map((r) => ({
          stageNo: r.stageNo,
          nameEn: r.nameEn,
          nameAr: r.nameAr,
          permission: r.permissionCode as PermissionCode,
          roleId: r.roleId,
          side: r.side as StageSide,
          minQty: r.minQty,
          minValue: r.minValue === null ? null : Number(r.minValue),
          valueCurrency: r.valueCurrency,
        })),
    }));
  }

  async put(process: WorkflowProcess, input: PutWorkflowInput): Promise<WorkflowDto> {
    const errors = validateWorkflow(process, input.stages);
    if (errors.length) throw new AppError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, errors.join('; '), { errors });
    const { tenantId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const before = (await this.getAll()).find((w) => w.process === process)!;
    await db.deleteFrom('workflowStages').where('process', '=', process).execute();
    if (input.stages.length) {
      await db
        .insertInto('workflowStages')
        .values(
          input.stages.map((s, i) => ({
            tenantId,
            process,
            stageNo: i + 1,
            nameEn: s.nameEn,
            nameAr: s.nameAr,
            permissionCode: s.permission,
            roleId: s.roleId,
            side: s.side,
            minQty: s.minQty,
            minValue: s.minValue,
            valueCurrency: s.valueCurrency,
          })),
        )
        .execute();
    }
    const after = (await this.getAll()).find((w) => w.process === process)!;
    await this.audit.record({ action: 'workflow.update', entityType: 'workflow', entityId: null, before, after });
    return after;
  }

  // ------------------------------------------------------------ lifecycle

  /** Opens an approval round. Returns 'approved' when no stage applies (handler already ran). */
  async start(subject: WorkflowSubject): Promise<{ requestId: string; status: 'pending' | 'approved' }> {
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const defs = (await this.getAll()).find((w) => w.process === subject.process)!.stages;
    const measure = subject.amount
      ? { qty: 0, valueByCurrency: { [subject.amount.currency]: Number(subject.amount.value) } }
      : await this.measure(subject.lines ?? [], defs);
    let stages = applicableStages(defs, measure);
    if (!stages.length && subject.requiredStage) stages = [{ stageNo: 0, ...subject.requiredStage }];

    const request = await db
      .insertInto('approvalRequests')
      .values({
        tenantId,
        process: subject.process,
        documentId: subject.documentId,
        documentNumber: subject.documentNumber,
        locationId: subject.homeLocationId,
        status: stages.length ? 'pending' : 'approved',
        currentStage: stages.length ? 1 : 0,
        stageCount: stages.length,
        qty: measure.qty,
        amount: subject.amount?.value ?? null,
        currency: subject.amount?.currency ?? null,
        summary: subject.summary,
        requestedBy: userId,
        decidedAt: stages.length ? null : new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    if (stages.length) {
      await db
        .insertInto('approvalRequestStages')
        .values(
          stages.map((s, i) => {
            const locationId = subject.sides[s.side];
            if (!locationId) throw new Error(`Workflow side ${s.side} has no location for ${subject.process}`);
            return {
              tenantId,
              requestId: request.id,
              stageNo: i + 1,
              nameEn: s.nameEn,
              nameAr: s.nameAr,
              permissionCode: s.permission,
              roleId: s.roleId,
              locationId,
            };
          }),
        )
        .execute();
    }
    await db.insertInto('approvalActions').values({ tenantId, requestId: request.id, stageNo: null, action: 'submit', actorId: userId }).execute();
    await this.audit.record({
      action: 'approval.submit',
      entityType: subject.process,
      entityId: subject.documentId,
      locationId: subject.homeLocationId,
      after: { requestId: request.id, stages: stages.length, qty: measure.qty },
    });

    if (!stages.length) {
      await db
        .insertInto('approvalActions')
        .values({ tenantId, requestId: request.id, stageNo: null, action: 'auto_approve', actorId: null, comment: 'No approval stage applies' })
        .execute();
      await this.handler(subject.process).onApproved(subject.documentId, request.id);
      return { requestId: request.id, status: 'approved' };
    }
    return { requestId: request.id, status: 'pending' };
  }

  async decide(requestId: string, input: DecideApprovalInput): Promise<ApprovalRequestDto> {
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const req = await db.selectFrom('approvalRequests').selectAll().where('id', '=', requestId).forUpdate().executeTakeFirst();
    if (!req) throw AppError.notFound('Approval request');
    if (req.status !== 'pending') throw AppError.invalidState(`This request is already ${req.status}`);
    const stage = await db
      .selectFrom('approvalRequestStages')
      .selectAll()
      .where('requestId', '=', requestId)
      .where('stageNo', '=', req.currentStage)
      .executeTakeFirstOrThrow();
    const roles = await this.roleCoverage(userId!);
    if (req.requestedBy === userId && (await this.fourEyes())) {
      throw AppError.forbidden(ERROR_CODES.SELF_APPROVAL, 'Four-eyes rule: you cannot decide a request you submitted', { rule: 'fourEyes' });
    }
    if (!this.canAct(stage, roles)) {
      throw AppError.forbidden(ERROR_CODES.NOT_APPROVER, 'You are not an approver for the current stage', {
        permission: stage.permissionCode,
        locationId: stage.locationId,
        roleId: stage.roleId,
      });
    }

    const next = nextApprovalState({ stageNo: req.currentStage, stageCount: req.stageCount }, input.action);
    await db
      .insertInto('approvalActions')
      .values({ tenantId, requestId, stageNo: req.currentStage, action: input.action, actorId: userId, comment: input.comment ?? null })
      .execute();
    await db
      .updateTable('approvalRequests')
      .set({ status: next.status, currentStage: next.stageNo, decidedAt: next.status === 'pending' ? null : new Date() })
      .where('id', '=', requestId)
      .execute();
    await this.audit.record({
      action: `approval.${input.action}`,
      entityType: req.process,
      entityId: req.documentId,
      locationId: stage.locationId,
      before: { stage: req.currentStage, status: req.status },
      after: { stage: next.stageNo, status: next.status, comment: input.comment ?? null },
    });

    const handler = this.handler(req.process as WorkflowProcess);
    if (next.status === 'approved') await handler.onApproved(req.documentId, requestId);
    else if (next.status === 'rejected') await handler.onRejected(req.documentId, input.comment ?? null);
    else if (next.status === 'returned') await handler.onReturned(req.documentId, input.comment ?? null);
    return (await this.dtos([requestId], roles))[0]!;
  }

  /** The requester (or an editor) withdraws a document that is waiting. */
  async cancelPending(documentId: string, comment?: string): Promise<void> {
    const { tenantId, userId } = this.tenantDb.context();
    const db = this.tenantDb.db();
    const req = await db
      .selectFrom('approvalRequests')
      .select(['id', 'currentStage'])
      .where('documentId', '=', documentId)
      .where('status', '=', 'pending')
      .forUpdate()
      .executeTakeFirst();
    if (!req) return;
    await db.updateTable('approvalRequests').set({ status: 'cancelled', decidedAt: new Date() }).where('id', '=', req.id).execute();
    await db
      .insertInto('approvalActions')
      .values({ tenantId, requestId: req.id, stageNo: req.currentStage, action: 'cancel', actorId: userId, comment: comment ?? null })
      .execute();
  }

  // ------------------------------------------------------------ reads

  /** FR-WF-04: requests whose CURRENT stage the viewer may act on. */
  async inbox(process?: WorkflowProcess): Promise<ApprovalRequestDto[]> {
    const { userId } = this.tenantDb.context();
    const roles = await this.roleCoverage(userId!);
    const ids = await this.actionableIds(roles, process);
    const dtos = await this.dtos(ids, roles);
    return dtos.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async inboxSummary(): Promise<InboxSummaryDto> {
    const { userId } = this.tenantDb.context();
    const roles = await this.roleCoverage(userId!);
    const rows = await this.pendingWithStage();
    const byProcess = Object.fromEntries(WORKFLOW_PROCESSES.map((p) => [p, 0])) as Record<WorkflowProcess, number>;
    let pending = 0;
    for (const r of rows) {
      if (!this.canAct(r, roles)) continue;
      pending++;
      if (r.process in byProcess) byProcess[r.process as WorkflowProcess]++;
    }
    return { pending, byProcess };
  }

  /** All rounds of one document, oldest first (FR-WF-03: current stage + full history). */
  async forDocument(documentId: string): Promise<ApprovalRequestDto[]> {
    const { userId } = this.tenantDb.context();
    const rows = await this.tenantDb
      .db()
      .selectFrom('approvalRequests')
      .select('id')
      .where('documentId', '=', documentId)
      .orderBy('createdAt')
      .execute();
    if (!rows.length) return [];
    const roles = await this.roleCoverage(userId!);
    const dtos = await this.dtos(
      rows.map((r) => r.id),
      roles,
    );
    return dtos.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Document ids (of `process`) currently waiting at a stage the viewer can act on. */
  async actionableDocumentIds(process: WorkflowProcess): Promise<Set<string>> {
    const { userId } = this.tenantDb.context();
    const roles = await this.roleCoverage(userId!);
    const rows = await this.pendingWithStage(process);
    return new Set(rows.filter((r) => this.canAct(r, roles)).map((r) => r.documentId));
  }

  // ------------------------------------------------------------ internals

  private async fourEyes(): Promise<boolean> {
    return (await this.settings.get()).approvals.fourEyes;
  }

  private handler(process: WorkflowProcess): WorkflowHandler {
    const h = this.handlers.get(process);
    if (!h) throw new Error(`No workflow handler for ${process}`);
    return h;
  }

  private canAct(
    stage: { permissionCode: string; locationId: string; roleId: string | null; requestedBy?: string | null },
    roles: RoleCoverage,
  ): boolean {
    if (stage.requestedBy && roles.selfBlocked === stage.requestedBy) return false;
    const grants = this.access.current();
    if (!grants.canAt(stage.permissionCode as PermissionCode, stage.locationId)) return false;
    if (!stage.roleId) return true;
    const cover = roles.get(stage.roleId);
    return cover === 'all' || (cover !== undefined && cover.has(stage.locationId));
  }

  private async roleCoverage(userId: string): Promise<RoleCoverage> {
    const rows = await this.tenantDb
      .db()
      .selectFrom('roleAssignments as ra')
      .leftJoin('roleAssignmentLocations as ral', 'ral.assignmentId', 'ra.id')
      .select(['ra.roleId', 'ra.allLocations', 'ral.locationId'])
      .where('ra.userId', '=', userId)
      .execute();
    const map: RoleCoverage = new Map();
    if (await this.fourEyes()) map.selfBlocked = userId;
    for (const r of rows) {
      const cur = map.get(r.roleId);
      if (cur === 'all') continue;
      if (r.allLocations) map.set(r.roleId, 'all');
      else {
        const set = cur ?? new Set<string>();
        if (r.locationId) set.add(r.locationId);
        map.set(r.roleId, set);
      }
    }
    return map;
  }

  private pendingWithStage(process?: WorkflowProcess) {
    let q = this.tenantDb
      .db()
      .selectFrom('approvalRequests as r')
      .innerJoin('approvalRequestStages as s', (j) => j.onRef('s.requestId', '=', 'r.id').onRef('s.stageNo', '=', 'r.currentStage'))
      .select(['r.id', 'r.process', 'r.documentId', 'r.requestedBy', 's.permissionCode', 's.locationId', 's.roleId'])
      .where('r.status', '=', 'pending');
    if (process) q = q.where('r.process', '=', process);
    return q.orderBy('r.createdAt').limit(1000).execute();
  }

  private async actionableIds(roles: RoleCoverage, process?: WorkflowProcess): Promise<string[]> {
    const rows = await this.pendingWithStage(process);
    return rows.filter((r) => this.canAct(r, roles)).map((r) => r.id);
  }

  /** Total units and retail value per currency (only currencies some stage asks about). */
  private async measure(lines: { variantId: string; qty: number }[], stages: WorkflowStageDef[]) {
    const qty = lines.reduce((s, l) => s + Math.abs(l.qty), 0);
    const currencies = [...new Set(stages.map((s) => s.valueCurrency).filter((c): c is string => !!c))];
    const valueByCurrency: Record<string, number> = {};
    if (currencies.length && lines.length) {
      const prices = await this.tenantDb
        .db()
        .selectFrom('variantPrices as vp')
        .innerJoin('priceLists as pl', 'pl.id', 'vp.priceListId')
        .select(['vp.variantId', 'pl.currency', 'vp.price'])
        .where('pl.currency', 'in', currencies)
        .where(
          'vp.variantId',
          'in',
          lines.map((l) => l.variantId),
        )
        .execute();
      const qtyBy = new Map(lines.map((l) => [l.variantId, Math.abs(l.qty)]));
      for (const c of currencies) valueByCurrency[c] = 0;
      for (const p of prices) valueByCurrency[p.currency] = (valueByCurrency[p.currency] ?? 0) + Number(p.price) * (qtyBy.get(p.variantId) ?? 0);
    }
    return { qty, valueByCurrency };
  }

  private async dtos(ids: string[], roles: RoleCoverage): Promise<ApprovalRequestDto[]> {
    if (!ids.length) return [];
    const db = this.tenantDb.db();
    const [reqs, stages, actions] = await Promise.all([
      db.selectFrom('approvalRequests').selectAll().where('id', 'in', ids).execute(),
      db.selectFrom('approvalRequestStages').selectAll().where('requestId', 'in', ids).orderBy('stageNo').execute(),
      db.selectFrom('approvalActions').selectAll().where('requestId', 'in', ids).orderBy('id').execute(),
    ]);
    const roleIds = [...new Set(stages.map((s) => s.roleId).filter((x): x is string => !!x))];
    const [locs, users, roleRows] = await Promise.all([
      this.refs.locations(stages.map((s) => s.locationId)),
      this.refs.users([...reqs.map((r) => r.requestedBy), ...actions.map((a) => a.actorId)]),
      roleIds.length ? db.selectFrom('roles').select(['id', 'name']).where('id', 'in', roleIds).execute() : Promise.resolve([]),
    ]);
    const roleName = new Map(roleRows.map((r) => [r.id, r.name]));
    return reqs.map((r) => {
      const own = stages.filter((s) => s.requestId === r.id);
      const current = own.find((s) => s.stageNo === r.currentStage);
      return {
        id: r.id,
        process: r.process as WorkflowProcess,
        documentId: r.documentId,
        documentNumber: r.documentNumber,
        status: r.status,
        currentStage: r.currentStage,
        stages: own.map((s) => ({
          stageNo: s.stageNo,
          nameEn: s.nameEn,
          nameAr: s.nameAr,
          permission: s.permissionCode as PermissionCode,
          role: s.roleId ? { id: s.roleId, name: roleName.get(s.roleId) ?? '' } : null,
          location: locs.get(s.locationId) ? RefsService.loc(locs.get(s.locationId)!) : null,
          state:
            r.status === 'approved' || s.stageNo < r.currentStage
              ? 'done'
              : s.stageNo === r.currentStage && r.status === 'pending'
                ? 'current'
                : 'waiting',
        })),
        actions: actions
          .filter((a) => a.requestId === r.id)
          .map((a) => ({
            stageNo: a.stageNo,
            action: a.action,
            actor: a.actorId ? (users.get(a.actorId) ?? null) : null,
            comment: a.comment,
            createdAt: a.createdAt.toISOString(),
          })),
        requestedBy: r.requestedBy ? (users.get(r.requestedBy) ?? null) : null,
        qty: r.qty,
        amount: r.amount !== null && r.currency ? fromMinor(toMinor(String(r.amount), r.currency), r.currency) : null,
        currency: r.currency,
        summary: r.summary,
        createdAt: r.createdAt.toISOString(),
        decidedAt: r.decidedAt?.toISOString() ?? null,
        canAct: r.status === 'pending' && !!current && this.canAct({ ...current, requestedBy: r.requestedBy }, roles),
        ownRequest: !!roles.selfBlocked && r.requestedBy === roles.selfBlocked,
      };
    });
  }
}
