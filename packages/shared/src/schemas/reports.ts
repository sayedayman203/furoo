import { z } from 'zod';
import type { InboxSummaryDto, LocRef } from './inventory.js';

// ---------------------------------------------------------------- reports (SRS 6.3)

export const REPORT_KEYS = [
  'sales_by_branch',
  'sales_by_product',
  'sales_by_cashier',
  'stock_on_hand',
  'stock_movements',
  'transfers',
  'cashbox',
  'expenses',
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/** Dates are business days in each branch's own time zone; `to` is inclusive. */
export const reportParamsSchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    locationId: z.uuid().optional(),
  })
  .refine((p) => p.from <= p.to, { message: '"from" must not be after "to"', path: ['from'] })
  .refine((p) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 <= 366, { message: 'At most one year per report', path: ['to'] });
export type ReportParams = z.infer<typeof reportParamsSchema>;

export type ReportColumnType = 'text' | 'number' | 'money' | 'date' | 'datetime';

export interface ReportColumn {
  key: string;
  en: string;
  ar: string;
  type: ReportColumnType;
  /** Added up (per currency) in the totals rows. */
  total?: boolean;
}

export type ReportCell = string | number | null;

export interface ReportResult {
  key: ReportKey;
  titleEn: string;
  titleAr: string;
  params: ReportParams;
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  /** One totals row per currency - amounts in different currencies are never added together. */
  totals: { currency: string; values: Record<string, ReportCell> }[];
  /** true when the row cap was hit (exports then say so). */
  truncated: boolean;
}

export const EXPORT_FORMATS = ['xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const createExportSchema = z.object({
  report: z.enum(REPORT_KEYS),
  format: z.enum(EXPORT_FORMATS),
  locale: z.enum(['ar', 'en']).default('ar'),
  params: reportParamsSchema,
});
export type CreateExportInput = z.infer<typeof createExportSchema>;

export type ExportStatus = 'queued' | 'running' | 'done' | 'failed';

export interface ExportJobDto {
  id: string;
  report: ReportKey;
  format: ExportFormat;
  locale: 'ar' | 'en';
  params: ReportParams;
  status: ExportStatus;
  fileName: string | null;
  sizeBytes: number | null;
  rowCount: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

// ---------------------------------------------------------------- owner dashboard (SRS 6.3, FR-REP-01..05)

export interface SalesFigure {
  net: string;
  receipts: number;
}

export interface DashboardSalesDto {
  currency: string;
  today: SalesFigure;
  yesterday: SalesFigure;
  /** Same weekday one week ago. */
  lastWeek: SalesFigure;
  /** Daily net sales for the last 14 business days, oldest first. */
  trend: { date: string; net: string }[];
}

export interface DashboardBranchDto {
  location: LocRef;
  currency: string;
  today: SalesFigure;
  yesterday: SalesFigure;
  lastWeek: SalesFigure;
  /** Net sales of the last 7 days (ranking key). */
  week: string;
  rank: number;
}

export interface DashboardDto {
  generatedAt: string;
  branchCount: number;
  sales: DashboardSalesDto[];
  branches: DashboardBranchDto[];
  topProducts: { productId: string; code: string; nameEn: string; nameAr: string; currency: string; qty: number; net: string }[];
  lowStock: { total: number; threshold: number; items: { location: LocRef; sku: string; nameEn: string; nameAr: string; available: number }[] };
  slowMoving: {
    total: number;
    days: number;
    items: { location: LocRef; sku: string; nameEn: string; nameAr: string; onHand: number; lastSoldAt: string | null }[];
  };
  cashbox: {
    /** Counts short in the last 30 days. */
    shortages: { location: LocRef; currency: string; periodNumber: string; variance: string; closedAt: string }[];
    balances: { location: LocRef; currency: string; balance: string; openedAt: string | null }[];
    inTransit: { currency: string; amount: string; count: number }[];
  };
  alerts: { open: number; byType: Record<string, number> };
  approvals: InboxSummaryDto;
}
