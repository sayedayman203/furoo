import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies.js';
import { PERMISSION_CODES, type PermissionCode } from '../permissions.js';
import type { TenantSettings } from '../tenant-settings.js';
import type { LabelData } from '../inventory/labels.js';
import { WORKFLOW_PROCESSES, type ApprovalAction, type ApprovalStatus, type StageSide, type WorkflowProcess } from '../inventory/workflow.js';
import { codeSchema, listQuerySchema } from './common.js';
import { mobileSchema } from './pos.js';

/** Inventory contracts (SRS section 5, 4.4 and 3.3). */

const qty = z.number().int().min(1).max(100_000);
const qtyOrZero = z.number().int().min(0).max(100_000);
const cost = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,3})?$/, 'Invalid amount');

function uniqueVariants(lines: { variantId: string }[]) {
  return new Set(lines.map((l) => l.variantId)).size === lines.length;
}

// ------------------------------------------------------------------ statuses

export const TRANSFER_STATUSES = [
  'draft',
  'pending_approval',
  'returned',
  'rejected',
  'approved',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const RESERVATION_STATUSES = ['pending_approval', 'returned', 'rejected', 'held', 'in_transit', 'arrived', 'expired', 'cancelled'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const PO_STATUSES = ['ordered', 'partially_received', 'received', 'cancelled'] as const;
export type PurchaseOrderStatus = (typeof PO_STATUSES)[number];

export const COUNT_STATUSES = ['counting', 'pending_approval', 'returned', 'approved', 'rejected', 'cancelled'] as const;
export type StockCountStatus = (typeof COUNT_STATUSES)[number];

export const MOVEMENT_REASONS = [
  'opening',
  'sale',
  'return',
  'exchange',
  'adjustment',
  'purchase_receipt',
  'manufacture_receipt',
  'transfer_out',
  'transfer_in',
  'count_adjustment',
  'reservation_hold',
  'reservation_release',
] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];

// ------------------------------------------------------------------ inputs

export const lineSchema = z.object({ variantId: z.uuid(), qty });
const lineZeroSchema = z.object({ variantId: z.uuid(), qty: qtyOrZero });

export const createTransferSchema = z
  .object({
    sourceId: z.uuid(),
    destinationId: z.uuid(),
    note: z.string().trim().max(500).optional(),
    lines: z.array(lineSchema).min(1).max(500).refine(uniqueVariants, 'Each variant may appear once'),
    /** false keeps it as a draft; true sends it straight into the approval workflow. */
    submit: z.boolean().default(true),
  })
  .refine((t) => t.sourceId !== t.destinationId, { message: 'Source and destination must differ', path: ['destinationId'] });
export type CreateTransferInput = z.infer<typeof createTransferSchema>;

export const updateTransferSchema = z.object({
  note: z.string().trim().max(500).optional(),
  lines: z.array(lineSchema).min(1).max(500).refine(uniqueVariants, 'Each variant may appear once'),
});
export type UpdateTransferInput = z.infer<typeof updateTransferSchema>;

/** Omit lines to dispatch everything requested; a line may be shipped short (or 0). */
export const dispatchTransferSchema = z.object({
  lines: z.array(lineZeroSchema).max(500).refine(uniqueVariants, 'Each variant may appear once').optional(),
});
export type DispatchTransferInput = z.infer<typeof dispatchTransferSchema>;

/** What actually arrived in this receipt; `final` closes the transfer and flags any difference. */
export const receiveTransferSchema = z.object({
  lines: z.array(lineZeroSchema).min(1).max(500).refine(uniqueVariants, 'Each variant may appear once'),
  final: z.boolean().default(true),
  note: z.string().trim().max(500).optional(),
});
export type ReceiveTransferInput = z.infer<typeof receiveTransferSchema>;

export const transferQuerySchema = listQuerySchema.extend({
  status: z.enum(TRANSFER_STATUSES).optional(),
  locationId: z.uuid().optional(),
  direction: z.enum(['in', 'out']).optional(),
});
export type TransferQuery = z.infer<typeof transferQuerySchema>;

export const createReservationSchema = z.object({
  sourceId: z.uuid(),
  requestingLocationId: z.uuid(),
  variantId: z.uuid(),
  qty: z.number().int().min(1).max(50),
  customer: z.object({ name: z.string().trim().min(1).max(120), mobile: mobileSchema }),
  note: z.string().trim().max(500).optional(),
});
export type CreateReservationInput = z.infer<typeof createReservationSchema>;

export const reservationQuerySchema = listQuerySchema.extend({
  status: z.enum(RESERVATION_STATUSES).optional(),
  locationId: z.uuid().optional(),
  mobile: z.string().trim().max(20).optional(),
});
export type ReservationQuery = z.infer<typeof reservationQuerySchema>;

export const createSupplierSchema = z.object({
  code: codeSchema,
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(30).optional(),
  email: z.email().optional(),
});
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;

export const createPurchaseOrderSchema = z.object({
  supplierId: z.uuid(),
  locationId: z.uuid(),
  currency: z.enum(CURRENCY_CODES),
  expectedAt: z.iso.date().optional(),
  note: z.string().trim().max(500).optional(),
  lines: z
    .array(z.object({ variantId: z.uuid(), qty, unitCost: cost }))
    .min(1)
    .max(500)
    .refine(uniqueVariants, 'Each variant may appear once'),
});
export type CreatePurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;

/** FR-PUR-03: received quantities per variant; differences from the order are recorded. */
export const receivePurchaseOrderSchema = z.object({
  lines: z.array(lineZeroSchema).min(1).max(500).refine(uniqueVariants, 'Each variant may appear once'),
  invoiceNo: z.string().trim().max(60).optional(),
  note: z.string().trim().max(500).optional(),
  /** Close the order even if not everything arrived. */
  close: z.boolean().default(false),
});
export type ReceivePurchaseOrderInput = z.infer<typeof receivePurchaseOrderSchema>;

/** FR-PUR-02: own / manufactured stock, no supplier or invoice. */
export const manufactureReceiptSchema = z.object({
  locationId: z.uuid(),
  note: z.string().trim().max(500).optional(),
  lines: z.array(lineSchema).min(1).max(500).refine(uniqueVariants, 'Each variant may appear once'),
});
export type ManufactureReceiptInput = z.infer<typeof manufactureReceiptSchema>;

export const supplierPaymentSchema = z.object({
  currency: z.enum(CURRENCY_CODES),
  amount: cost.refine((v) => Number(v) > 0, 'Must be positive'),
  paidAt: z.iso.date().optional(),
  reference: z.string().trim().max(60).optional(),
});
export type SupplierPaymentInput = z.infer<typeof supplierPaymentSchema>;

export const createStockCountSchema = z.object({
  locationId: z.uuid(),
  scope: z.enum(['full', 'partial']),
  note: z.string().trim().max(500).optional(),
});
export type CreateStockCountInput = z.infer<typeof createStockCountSchema>;

/** One scan (qty 1) or a typed quantity; `set` overwrites, `add` accumulates (negative corrects a mis-scan). */
export const countScanSchema = z
  .object({
    barcode: z.string().trim().min(1).max(64).optional(),
    variantId: z.uuid().optional(),
    qty: z.number().int().min(-1000).max(100_000).default(1),
    mode: z.enum(['add', 'set']).default('add'),
  })
  .refine((s) => !!s.barcode !== !!s.variantId, { message: 'Send a barcode or a variantId' });
export type CountScanInput = z.infer<typeof countScanSchema>;

export const workflowStageSchema = z
  .object({
    nameEn: z.string().trim().min(1).max(80),
    nameAr: z.string().trim().min(1).max(80),
    permission: z.enum(PERMISSION_CODES),
    roleId: z.uuid().nullable().default(null),
    side: z.enum(['source', 'destination', 'location']),
    minQty: z.number().int().min(1).nullable().default(null),
    minValue: z.number().positive().nullable().default(null),
    valueCurrency: z.enum(CURRENCY_CODES).nullable().default(null),
  })
  .refine((s) => s.minValue === null || s.valueCurrency !== null, { message: 'A value threshold needs a currency', path: ['valueCurrency'] });

export const putWorkflowSchema = z.object({ stages: z.array(workflowStageSchema).max(6) });
export type PutWorkflowInput = z.infer<typeof putWorkflowSchema>;
export const workflowProcessSchema = z.enum(WORKFLOW_PROCESSES);

export const decideApprovalSchema = z
  .object({ action: z.enum(['approve', 'reject', 'return']), comment: z.string().trim().max(500).optional() })
  .refine((d) => d.action === 'approve' || !!d.comment, { message: 'A reason is required', path: ['comment'] });
export type DecideApprovalInput = z.infer<typeof decideApprovalSchema>;

export const stockQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  productId: z.uuid().optional(),
  onlyAvailableBelow: z.coerce.number().int().optional(),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type StockQuery = z.infer<typeof stockQuerySchema>;

export const labelsQuerySchema = z
  .object({
    locationId: z.uuid(),
    /** Comma-separated variant ids, or a document whose lines become labels. */
    variantIds: z.string().max(20_000).optional(),
    receiptId: z.uuid().optional(),
    transferId: z.uuid().optional(),
  })
  .refine((q) => [q.variantIds, q.receiptId, q.transferId].filter(Boolean).length === 1, { message: 'Pick one source of labels' });
export type LabelsQuery = z.infer<typeof labelsQuerySchema>;

// ------------------------------------------------------------------ DTOs

export interface LocRef {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  type: 'branch' | 'warehouse';
}

export interface VariantRef {
  id: string;
  sku: string;
  barcode: string;
  productCode: string;
  nameEn: string;
  nameAr: string;
  size: string;
  colourEn: string;
  colourAr: string;
  colourHex: string | null;
}

export interface UserRef {
  id: string;
  fullName: string;
}

export interface StockRowDto {
  location: LocRef;
  variant: VariantRef;
  onHand: number;
  reserved: number;
  available: number;
  /** Units dispatched to this location and not received yet. */
  inTransitIn: number;
}

export interface MovementDto {
  id: string;
  location: LocRef;
  variant: VariantRef;
  qty: number;
  bucket: 'on_hand' | 'reserved';
  reason: MovementReason;
  refType: string | null;
  refId: string | null;
  user: UserRef | null;
  createdAt: string;
}

export interface ApprovalStageDto {
  stageNo: number;
  nameEn: string;
  nameAr: string;
  permission: PermissionCode;
  role: { id: string; name: string } | null;
  location: LocRef | null;
  state: 'done' | 'current' | 'waiting';
}

export interface ApprovalActionDto {
  stageNo: number | null;
  action: ApprovalAction | 'submit' | 'auto_approve' | 'cancel';
  actor: UserRef | null;
  comment: string | null;
  createdAt: string;
}

export interface ApprovalRequestDto {
  id: string;
  process: WorkflowProcess;
  documentId: string;
  documentNumber: string;
  status: ApprovalStatus;
  currentStage: number;
  stages: ApprovalStageDto[];
  actions: ApprovalActionDto[];
  requestedBy: UserRef | null;
  qty: number;
  /** Money documents (expenses, remittances). */
  amount: string | null;
  currency: string | null;
  summary: string;
  createdAt: string;
  decidedAt: string | null;
  /** Whether the viewer may act on the current stage. */
  canAct: boolean;
  /** Four-eyes rule: the viewer submitted this request, so they may not decide it. */
  ownRequest: boolean;
}

export interface TransferLineDto {
  variant: VariantRef;
  qtyRequested: number;
  qtyDispatched: number;
  qtyReceived: number;
}

export interface TransferDto {
  id: string;
  number: string;
  status: TransferStatus;
  source: LocRef;
  destination: LocRef;
  note: string | null;
  reservationId: string | null;
  requestedBy: UserRef | null;
  createdAt: string;
  dispatchedAt: string | null;
  receivedAt: string | null;
  totals: { requested: number; dispatched: number; received: number; inTransit: number; lines: number };
  hasDiscrepancy: boolean;
  lines?: TransferLineDto[];
  approvals?: ApprovalRequestDto[];
}

export interface ReservationDto {
  id: string;
  number: string;
  status: ReservationStatus;
  source: LocRef;
  requestingLocation: LocRef;
  variant: VariantRef;
  qty: number;
  customer: { name: string; mobile: string };
  expiresAt: string | null;
  transfer: { id: string; number: string; status: TransferStatus } | null;
  note: string | null;
  requestedBy: UserRef | null;
  createdAt: string;
  approvals?: ApprovalRequestDto[];
}

export interface SupplierDto {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  isActive: boolean;
  /** FR-PUR-01: amount owed per currency = received value - payments (never converted). */
  balances: { currency: string; received: string; paid: string; owed: string }[];
}

export interface PurchaseOrderLineDto {
  variant: VariantRef;
  qtyOrdered: number;
  qtyReceived: number;
  unitCost: string;
}

export interface PurchaseOrderDto {
  id: string;
  number: string;
  status: PurchaseOrderStatus;
  supplier: { id: string; code: string; name: string };
  location: LocRef;
  currency: string;
  expectedAt: string | null;
  note: string | null;
  total: string;
  qtyOrdered: number;
  qtyReceived: number;
  createdBy: UserRef | null;
  createdAt: string;
  lines?: PurchaseOrderLineDto[];
  receipts?: GoodsReceiptDto[];
}

export interface GoodsReceiptDto {
  id: string;
  number: string;
  kind: 'purchase' | 'manufacture';
  purchaseOrder: { id: string; number: string } | null;
  supplier: { id: string; code: string; name: string } | null;
  location: LocRef;
  currency: string | null;
  invoiceNo: string | null;
  note: string | null;
  receivedBy: UserRef | null;
  receivedAt: string;
  totalQty: number;
  totalCost: string | null;
  lines?: { variant: VariantRef; qty: number; qtyExpected: number | null; unitCost: string | null }[];
}

export interface StockCountLineDto {
  variant: VariantRef;
  countedQty: number;
  bookQty: number | null;
  variance: number | null;
}

export interface StockCountDto {
  id: string;
  number: string;
  status: StockCountStatus;
  scope: 'full' | 'partial';
  location: LocRef;
  note: string | null;
  startedBy: UserRef | null;
  createdAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  summary: { lines: number; counted: number; surplus: number; shortage: number; linesWithVariance: number };
  lines?: StockCountLineDto[];
  approvals?: ApprovalRequestDto[];
}

export interface WorkflowStageDto {
  stageNo: number;
  nameEn: string;
  nameAr: string;
  permission: PermissionCode;
  roleId: string | null;
  side: StageSide;
  minQty: number | null;
  minValue: number | null;
  valueCurrency: string | null;
}

export interface WorkflowDto {
  process: WorkflowProcess;
  stages: WorkflowStageDto[];
}

export interface LowStockRowDto {
  location: LocRef;
  variant: VariantRef;
  onHand: number;
  reserved: number;
  available: number;
}

export interface SlowMovingRowDto {
  location: LocRef;
  variant: VariantRef;
  onHand: number;
  lastSoldAt: string | null;
  daysSinceSale: number | null;
}

export interface LabelsDto {
  settings: TenantSettings['labels'];
  items: LabelData[];
}

export interface InboxSummaryDto {
  pending: number;
  byProcess: Record<WorkflowProcess, number>;
}
