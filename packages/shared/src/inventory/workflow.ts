import type { PermissionCode } from '../permissions.js';

/**
 * Configurable approval workflows (SRS 3.3). Pure rules shared by the API and
 * the back office: which processes can be approved, which permissions may
 * approve a stage, which location a stage is evaluated at, and which stages
 * apply to a given document (thresholds).
 */
export const WORKFLOW_PROCESSES = ['transfer', 'reservation', 'stock_count', 'expense', 'remittance'] as const;
export type WorkflowProcess = (typeof WORKFLOW_PROCESSES)[number];

/**
 * Where a stage's approver must hold the permission:
 *  - transfer / reservation: the `source` (shipping) or the `destination` (requesting) location
 *  - stock_count: the counted `location`
 *  - expense / remittance (M4): the branch whose cashbox pays / remits (`location`)
 */
export const STAGE_SIDES = {
  transfer: ['source', 'destination'],
  reservation: ['source', 'destination'],
  stock_count: ['location'],
  expense: ['location'],
  remittance: ['location'],
} as const satisfies Record<WorkflowProcess, readonly string[]>;
export type StageSide = 'source' | 'destination' | 'location';

/** Permissions that may be required at a stage, per process. */
export const STAGE_PERMISSIONS = {
  transfer: ['transfers.approve', 'transfers.dispatch'],
  reservation: ['transfers.approve', 'transfers.dispatch'],
  stock_count: ['stock_counts.approve'],
  expense: ['expenses.approve'],
  remittance: ['cashbox.approve'],
} as const satisfies Record<WorkflowProcess, readonly PermissionCode[]>;

export interface WorkflowStageDef {
  nameEn: string;
  nameAr: string;
  permission: PermissionCode;
  /** Optional: the approver must also hold this role (covering the stage location). */
  roleId: string | null;
  side: StageSide;
  /** The stage applies only when the document moves at least this many units. */
  minQty: number | null;
  /**
   * ...and/or is worth at least this much in `valueCurrency`: retail value for
   * stock documents, the amount itself for expenses and remittances. A stage
   * whose currency differs from the document's never applies (no conversion).
   */
  minValue: number | null;
  valueCurrency: string | null;
}

export interface WorkflowDocumentMeasure {
  /** Total units on the document (for counts: sum of absolute variances). */
  qty: number;
  /** Retail value per currency, only for the currencies stages ask about. */
  valueByCurrency: Record<string, number>;
}

/** Processes measured by money amount rather than by stock lines. */
export const AMOUNT_PROCESSES: readonly WorkflowProcess[] = ['expense', 'remittance'];

/** A stage applies when every threshold it sets is met. No thresholds = always applies. */
export function stageApplies(stage: WorkflowStageDef, doc: WorkflowDocumentMeasure): boolean {
  if (stage.minQty !== null && doc.qty < stage.minQty) return false;
  if (stage.minValue !== null) {
    const value = stage.valueCurrency ? (doc.valueByCurrency[stage.valueCurrency] ?? 0) : 0;
    if (value < stage.minValue) return false;
  }
  return true;
}

/**
 * The stages a document must pass, in order. An empty result means the
 * document is approved automatically (e.g. a one-branch shop without a chain,
 * or a small transfer under every threshold).
 */
export function applicableStages<S extends WorkflowStageDef>(stages: readonly S[], doc: WorkflowDocumentMeasure): S[] {
  return stages.filter((s) => stageApplies(s, doc));
}

/** Validation used by the API and the workflow editor. Returns error messages (empty = valid). */
export function validateWorkflow(process: WorkflowProcess, stages: readonly WorkflowStageDef[]): string[] {
  const errors: string[] = [];
  const perms = STAGE_PERMISSIONS[process] as readonly string[];
  const sides = STAGE_SIDES[process] as readonly string[];
  stages.forEach((s, i) => {
    if (!perms.includes(s.permission)) errors.push(`stage ${i + 1}: permission ${s.permission} cannot approve ${process}`);
    if (!sides.includes(s.side)) errors.push(`stage ${i + 1}: side ${s.side} is not valid for ${process}`);
    if (s.minValue !== null && !s.valueCurrency) errors.push(`stage ${i + 1}: a value threshold needs a currency`);
    if (s.minQty !== null && AMOUNT_PROCESSES.includes(process))
      errors.push(`stage ${i + 1}: ${process} stages use an amount threshold, not a quantity`);
  });
  return errors;
}

export type ApprovalAction = 'approve' | 'reject' | 'return';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'returned' | 'cancelled';

/** State transition of one approval request when an approver acts on the current stage. */
export function nextApprovalState(
  current: { stageNo: number; stageCount: number },
  action: ApprovalAction,
): { status: ApprovalStatus; stageNo: number } {
  if (action === 'reject') return { status: 'rejected', stageNo: current.stageNo };
  if (action === 'return') return { status: 'returned', stageNo: current.stageNo };
  if (current.stageNo >= current.stageCount) return { status: 'approved', stageNo: current.stageNo };
  return { status: 'pending', stageNo: current.stageNo + 1 };
}
