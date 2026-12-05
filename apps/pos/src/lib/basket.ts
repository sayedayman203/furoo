import { changeDue, computeTotals, type PaymentMethod, type PosCatalogItem, type ReceiptData, type SaleInput } from '@mbr/shared';

/** One row in the till's basket. qty < 0 = an item coming back (return / exchange). */
export interface CartLine {
  key: string;
  item: PosCatalogItem;
  qty: number;
  unitPrice: string;
  discountPct: number;
  originalLineId?: string;
}

export interface PaymentEntry {
  method: PaymentMethod;
  amount: string;
  tendered?: string;
  reference?: string;
}

export interface Basket {
  kind: SaleInput['kind'];
  lines: CartLine[];
  originalSaleId?: string;
  originalReceiptNo?: string;
  customer?: { name: string; mobile: string } | null;
}

export function basketTotals(lines: CartLine[], currency: string) {
  return computeTotals(lines, currency);
}

export function addItem(lines: CartLine[], item: PosCatalogItem): CartLine[] {
  const existing = lines.find((l) => l.item.variantId === item.variantId && l.qty > 0);
  if (existing) return lines.map((l) => (l === existing ? { ...l, qty: l.qty + 1 } : l));
  return [...lines, { key: crypto.randomUUID(), item, qty: 1, unitPrice: item.price!, discountPct: 0 }];
}

export function buildSale(b: Basket, ids: { receiptNo: string; shiftId: string; cashierId: string }, payments: PaymentEntry[]): SaleInput {
  return {
    id: crypto.randomUUID(),
    receiptNo: ids.receiptNo,
    kind: b.kind,
    shiftId: ids.shiftId,
    cashierId: ids.cashierId,
    customer: b.customer ?? null,
    originalSaleId: b.originalSaleId ?? null,
    lines: b.lines.map((l) => ({
      id: crypto.randomUUID(),
      variantId: l.item.variantId,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discountPct: l.discountPct,
      originalLineId: l.originalLineId ?? null,
    })),
    payments: payments.map((p) => ({ method: p.method, amount: p.amount, tendered: p.tendered || null, reference: p.reference || null })),
  };
}

export function buildReceiptData(
  b: Basket,
  sale: SaleInput,
  ctx: { tenantName: string; branch: ReceiptData['branch']; cashierName: string; currency: string; occurredAt: string },
): ReceiptData {
  const totals = computeTotals(b.lines, ctx.currency);
  return {
    tenantName: ctx.tenantName,
    branch: ctx.branch,
    receiptNo: sale.receiptNo,
    kind: sale.kind,
    occurredAt: ctx.occurredAt,
    cashierName: ctx.cashierName,
    customer: sale.customer ?? null,
    currency: ctx.currency,
    originalReceiptNo: b.originalReceiptNo ?? null,
    lines: b.lines.map((l, i) => ({
      nameEn: l.item.nameEn,
      nameAr: l.item.nameAr,
      size: l.item.size,
      colourEn: l.item.colourEn,
      colourAr: l.item.colourAr,
      barcode: l.item.barcode,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discountPct: l.discountPct,
      discountAmount: totals.lines[i]!.discountAmount,
      lineTotal: totals.lines[i]!.lineTotal,
    })),
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    total: totals.total,
    payments: sale.payments.map((p) => ({
      method: p.method,
      amount: p.amount,
      tendered: p.tendered ?? null,
      change: p.method === 'cash' && p.tendered ? changeDue(p.amount, p.tendered, ctx.currency) : null,
    })),
  };
}
