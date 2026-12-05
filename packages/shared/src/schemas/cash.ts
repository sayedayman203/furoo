import { z } from 'zod';
import type { CashboxMovementKind } from '../cash/cashbox.js';
import { listQuerySchema, moneySchema, nameArSchema, nameEnSchema } from './common.js';
import type { ApprovalRequestDto, LocRef, UserRef } from './inventory.js';

// ---------------------------------------------------------------- cashbox (SRS 6.1)

export const REMIT_DESTINATIONS = ['head_office', 'bank'] as const;
export type RemitDestination = (typeof REMIT_DESTINATIONS)[number];

export const REMITTANCE_STATUSES = ['pending_approval', 'returned', 'in_transit', 'received', 'rejected', 'cancelled'] as const;
export type RemittanceStatus = (typeof REMITTANCE_STATUSES)[number];

const noteSchema = z.string().trim().max(500);

/** Count the box, close the period and send cash to head office / the bank. */
export const closePeriodSchema = z.object({
  countedCash: moneySchema,
  remitAmount: moneySchema,
  destination: z.enum(REMIT_DESTINATIONS),
  reference: z.string().trim().max(80).optional(),
  note: noteSchema.optional(),
});
export type ClosePeriodInput = z.infer<typeof closePeriodSchema>;

/** After "return for changes" the amount is fixed (the cash is already counted); only the paperwork changes. */
export const resubmitRemittanceSchema = z.object({
  destination: z.enum(REMIT_DESTINATIONS),
  reference: z.string().trim().max(80).optional(),
  note: noteSchema.optional(),
});
export type ResubmitRemittanceInput = z.infer<typeof resubmitRemittanceSchema>;

export const confirmRemittanceSchema = z.object({
  receivedAmount: moneySchema,
  note: noteSchema.optional(),
});
export type ConfirmRemittanceInput = z.infer<typeof confirmRemittanceSchema>;

export const cashListQuerySchema = listQuerySchema.extend({
  locationId: z.uuid().optional(),
  status: z.string().trim().max(32).optional(),
});
export type CashListQuery = z.infer<typeof cashListQuerySchema>;

export interface CashboxMovementDto {
  id: string;
  kind: CashboxMovementKind;
  amount: string;
  /** Running balance after this movement. */
  balance: string;
  refType: string | null;
  refId: string | null;
  refNumber: string | null;
  note: string | null;
  user: UserRef | null;
  createdAt: string;
}

export interface CashboxPeriodDto {
  id: string;
  number: string;
  location: LocRef;
  currency: string;
  status: 'open' | 'closed';
  openingBalance: string;
  /** Live for an open period; the expected figure at the count for a closed one. */
  expected: string;
  inflows: string;
  expenses: string;
  shiftsClosed: number;
  openedAt: string;
  closedAt: string | null;
  countedCash: string | null;
  variance: string | null;
  remitted: string | null;
  carriedOver: string | null;
  closedBy: UserRef | null;
  remittanceId: string | null;
  movements?: CashboxMovementDto[];
}

export interface CashboxDto {
  location: LocRef;
  currency: string;
  balance: string;
  openPeriod: CashboxPeriodDto | null;
  lastClosedAt: string | null;
  /** Variance of the last count (negative = shortage). */
  lastVariance: string | null;
  pendingRemittances: number;
}

export interface RemittanceDto {
  id: string;
  number: string;
  location: LocRef;
  periodId: string;
  periodNumber: string;
  currency: string;
  amount: string;
  destination: RemitDestination;
  reference: string | null;
  note: string | null;
  status: RemittanceStatus;
  receivedAmount: string | null;
  difference: string | null;
  receivedBy: UserRef | null;
  receivedAt: string | null;
  requestedBy: UserRef | null;
  createdAt: string;
  canConfirm: boolean;
  approvals?: ApprovalRequestDto[];
}

// ---------------------------------------------------------------- expenses (SRS 6.2)

export const EXPENSE_STATUSES = ['pending_approval', 'returned', 'paid', 'rejected', 'cancelled'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const expenseCategorySchema = z.object({
  nameEn: nameEnSchema,
  nameAr: nameArSchema,
  isActive: z.boolean().default(true),
});
export type ExpenseCategoryInput = z.infer<typeof expenseCategorySchema>;

export const expenseLimitSchema = z.object({
  perExpense: moneySchema.nullable(),
  monthly: moneySchema.nullable(),
});
export type ExpenseLimitInput = z.infer<typeof expenseLimitSchema>;

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const createExpenseSchema = z.object({
  locationId: z.uuid(),
  categoryId: z.uuid(),
  amount: moneySchema.refine((v) => Number(v) > 0, 'Amount must be positive'),
  description: z.string().trim().min(1).max(300),
  payee: z.string().trim().max(120).optional(),
  spentOn: dateSchema.optional(),
});
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

/** Editable only while returned for changes; resubmitting opens a new approval round. */
export const updateExpenseSchema = createExpenseSchema.omit({ locationId: true }).partial();
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;

export const expenseQuerySchema = cashListQuerySchema.extend({
  categoryId: z.uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});
export type ExpenseQuery = z.infer<typeof expenseQuerySchema>;

export const RECEIPT_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

export interface ExpenseCategoryDto {
  id: string;
  nameEn: string;
  nameAr: string;
  isActive: boolean;
}

export interface ExpenseLimitDto {
  location: LocRef;
  currency: string;
  perExpense: string | null;
  monthly: string | null;
  /** Paid this calendar month (branch time zone). */
  monthSpent: string;
}

export interface ExpenseDto {
  id: string;
  number: string;
  location: LocRef;
  category: ExpenseCategoryDto;
  currency: string;
  amount: string;
  description: string;
  payee: string | null;
  spentOn: string;
  status: ExpenseStatus;
  overLimit: { perExpense: boolean; monthly: boolean };
  hasReceipt: boolean;
  receiptName: string | null;
  paidAt: string | null;
  periodId: string | null;
  requestedBy: UserRef | null;
  createdAt: string;
  approvals?: ApprovalRequestDto[];
}
