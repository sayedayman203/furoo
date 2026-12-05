import { z } from 'zod';
import type { OfflineStatus } from '../pos/offline.js';
import type { PaymentMethod } from '../pos/shift.js';

/**
 * POS contracts. Every record a till creates gets its id ON THE DEVICE
 * (UUID v4), so the same sale can be sent any number of times and still be
 * stored once (SRS FR-OFF-03).
 */

/** Non-negative decimal string. */
const amount = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,3})?$/, 'Invalid amount');
/** Signed decimal string (refunds are negative). */
const signedAmount = z
  .string()
  .trim()
  .regex(/^-?\d{1,10}(\.\d{1,3})?$/, 'Invalid amount');

export const PAYMENT_METHODS = ['cash', 'card', 'ewallet'] as const satisfies readonly PaymentMethod[];
export const SALE_KINDS = ['sale', 'return', 'exchange'] as const;
export type SaleKind = (typeof SALE_KINDS)[number];

export const registerDeviceSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  name: z.string().trim().min(1).max(60),
  appVersion: z.string().max(32).optional(),
});
export type RegisterDeviceInput = z.infer<typeof registerDeviceSchema>;

export const mobileSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, 'Invalid mobile number');

export const saleLineSchema = z.object({
  id: z.uuid(),
  variantId: z.uuid(),
  qty: z
    .number()
    .int()
    .refine((q) => q !== 0 && Math.abs(q) <= 999, 'qty must be non-zero'),
  unitPrice: amount,
  discountPct: z.number().min(0).max(100).multipleOf(0.01).default(0),
  /** For returned lines: the original sale line being brought back. */
  originalLineId: z.uuid().nullable().optional(),
});
export type SaleLineInput = z.infer<typeof saleLineSchema>;

export const salePaymentSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  amount: signedAmount,
  /** Cash handed over by the customer, for the change line on the receipt. */
  tendered: amount.nullable().optional(),
  reference: z.string().trim().max(64).nullable().optional(),
});

export const saleSchema = z
  .object({
    id: z.uuid(),
    receiptNo: z.string().trim().min(3).max(40),
    kind: z.enum(SALE_KINDS),
    shiftId: z.uuid(),
    cashierId: z.uuid(),
    customer: z
      .object({ name: z.string().trim().min(1).max(120), mobile: mobileSchema })
      .nullable()
      .optional(),
    originalSaleId: z.uuid().nullable().optional(),
    lines: z.array(saleLineSchema).min(1).max(200),
    payments: z.array(salePaymentSchema).max(6),
  })
  .superRefine((s, ctx) => {
    const pos = s.lines.some((l) => l.qty > 0);
    const neg = s.lines.some((l) => l.qty < 0);
    const ok = s.kind === 'sale' ? pos && !neg : s.kind === 'return' ? neg && !pos : pos && neg;
    if (!ok) ctx.addIssue({ code: 'custom', path: ['lines'], message: `Line quantities do not match a ${s.kind}` });
    if (s.kind === 'exchange' && !s.originalSaleId)
      ctx.addIssue({ code: 'custom', path: ['originalSaleId'], message: 'An exchange needs the original sale' });
  });
export type SaleInput = z.infer<typeof saleSchema>;

const eventBase = { id: z.uuid(), seq: z.number().int().min(1), occurredAt: z.iso.datetime({ offset: true }) };

export const syncEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...eventBase,
    type: z.literal('shift.open'),
    payload: z.object({ shiftId: z.uuid(), cashierId: z.uuid(), openingFloat: amount }),
  }),
  z.object({
    ...eventBase,
    type: z.literal('shift.close'),
    payload: z.object({ shiftId: z.uuid(), cashierId: z.uuid(), countedCash: amount, note: z.string().trim().max(500).nullable().optional() }),
  }),
  z.object({ ...eventBase, type: z.literal('sale.record'), payload: z.object({ sale: saleSchema }) }),
]);
export type SyncEvent = z.infer<typeof syncEventSchema>;
export type SyncEventType = SyncEvent['type'];

export const syncRequestSchema = z.object({
  deviceId: z.uuid(),
  /** Device-side queue state, for the back office "till health" view. */
  pending: z.object({ count: z.number().int().min(0), oldestAt: z.iso.datetime({ offset: true }).nullable() }).optional(),
  appVersion: z.string().max(32).optional(),
  events: z.array(z.unknown()).max(200),
});
export type SyncRequest = z.infer<typeof syncRequestSchema>;

/**
 * Per-event outcome. The device deletes `applied`, `duplicate` and `rejected`
 * events from its queue and keeps `retry` (a dependency, e.g. the shift, has
 * not reached the server yet) for the next round.
 */
export type SyncEventStatus = 'applied' | 'duplicate' | 'retry' | 'rejected';

export interface SyncEventResult {
  id: string;
  status: SyncEventStatus;
  code?: string;
  message?: string;
}

export interface SyncResponse {
  serverTime: string;
  results: SyncEventResult[];
  device: PosDeviceDto;
}

export interface PosDeviceDto {
  id: string;
  code: string;
  name: string;
  location: { id: string; code: string; nameEn: string; nameAr: string; currency: string };
  lastSyncAt: string | null;
  lastSeq: number;
  pendingCount: number;
  oldestPendingAt: string | null;
  appVersion: string | null;
  isActive: boolean;
  offline: OfflineStatus;
  openShiftId: string | null;
  createdAt: string;
}

/** One sellable item as cached on the till, already priced in the branch currency. */
export interface PosCatalogItem {
  variantId: string;
  productId: string;
  productCode: string;
  sku: string;
  barcode: string;
  nameEn: string;
  nameAr: string;
  size: string;
  sizeOrder: number;
  colourCode: string;
  colourEn: string;
  colourAr: string;
  colourHex: string | null;
  /** null = no price in this branch's currency yet: not sellable. */
  price: string | null;
  maxDiscountPct: number;
  isReturnable: boolean;
  isExchangeable: boolean;
  isActive: boolean;
  onHand: number;
  /** Units held for approved customer reservations (M3); not sellable. */
  reserved: number;
}

export interface PosCatalogDelta {
  /** Pass back as `since` next time to get only what changed. */
  cursor: string;
  full: boolean;
  items: PosCatalogItem[];
}

export interface SaleLineDto {
  id: string;
  lineNo: number;
  variantId: string;
  sku: string;
  barcode: string;
  productNameEn: string;
  productNameAr: string;
  size: string;
  colourEn: string;
  colourAr: string;
  qty: number;
  unitPrice: string;
  discountPct: number;
  discountAmount: string;
  lineTotal: string;
  originalLineId: string | null;
  /** Units of this line already brought back by later returns/exchanges. */
  returnedQty: number;
  isReturnable: boolean;
  isExchangeable: boolean;
}

export interface SaleDto {
  id: string;
  receiptNo: string;
  kind: SaleKind;
  location: { id: string; code: string; nameEn: string; nameAr: string };
  deviceId: string;
  shiftId: string;
  cashier: { id: string; fullName: string };
  customer: { id: string; name: string; mobile: string } | null;
  originalSale: { id: string; receiptNo: string } | null;
  currency: string;
  subtotal: string;
  discountTotal: string;
  total: string;
  occurredAt: string;
  syncedAt: string;
  lines?: SaleLineDto[];
  payments?: { method: PaymentMethod; amount: string; tendered: string | null; reference: string | null }[];
}

export interface ShiftDto {
  id: string;
  status: 'open' | 'closed';
  location: { id: string; code: string; nameEn: string; nameAr: string };
  device: { id: string; code: string; name: string };
  openedBy: { id: string; fullName: string };
  closedBy: { id: string; fullName: string } | null;
  currency: string;
  openedAt: string;
  closedAt: string | null;
  openingFloat: string;
  expectedCash: string | null;
  countedCash: string | null;
  variance: string | null;
  closeNote: string | null;
  salesCount: number;
  byMethod: Record<PaymentMethod, string>;
  netSales: string;
}

export const POS_ALERT_TYPES = [
  'negative_stock',
  'discount_over_limit',
  'permission_breach',
  'after_sales_rule',
  'shift_variance',
  'offline_threshold',
  'sold_while_locked',
  'sale_after_shift_close',
  // M3: inventory exceptions share the same alert board.
  'reserved_stock_sold',
  'transfer_discrepancy',
  'receipt_discrepancy',
  'reservation_expired',
  // M4: cash exceptions.
  'cashbox_shortage',
  'remittance_discrepancy',
  'expense_over_limit',
] as const;
export type PosAlertType = (typeof POS_ALERT_TYPES)[number];

export interface PosAlertDto {
  id: string;
  type: PosAlertType;
  location: { id: string; code: string; nameEn: string; nameAr: string };
  deviceId: string | null;
  refType: string | null;
  refId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
  resolvedAt: string | null;
}
