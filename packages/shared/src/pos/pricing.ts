import { fromMinor, percentOf, toMinor } from './money.js';

/**
 * Sale arithmetic shared by the POS (offline, on the device) and the API
 * (on sync). One implementation means the receipt the customer holds and the
 * record in head office can never disagree.
 *
 * Quantities are signed: a sold line has qty > 0, a returned line qty < 0. A
 * return is a sale document whose lines are all negative; an exchange is ONE
 * document mixing returned (negative) and new (positive) lines, so its total
 * is exactly the price difference the customer pays (> 0) or receives (< 0).
 */
export interface LineInput {
  qty: number;
  unitPrice: string;
  discountPct: number;
}

export interface PricedLine {
  grossMinor: number;
  discountMinor: number;
  totalMinor: number;
}

export function priceLine(line: LineInput, currency: string): PricedLine {
  const grossMinor = toMinor(line.unitPrice, currency) * line.qty;
  const discountMinor = percentOf(grossMinor, line.discountPct);
  return { grossMinor, discountMinor, totalMinor: grossMinor - discountMinor };
}

export interface SaleTotals {
  subtotal: string;
  discountTotal: string;
  total: string;
  /** Per-line results, same order as the input. */
  lines: { discountAmount: string; lineTotal: string }[];
}

export function computeTotals(lines: LineInput[], currency: string): SaleTotals {
  let subtotal = 0;
  let discount = 0;
  const out: SaleTotals['lines'] = [];
  for (const l of lines) {
    const p = priceLine(l, currency);
    subtotal += p.grossMinor;
    discount += p.discountMinor;
    out.push({ discountAmount: fromMinor(p.discountMinor, currency), lineTotal: fromMinor(p.totalMinor, currency) });
  }
  return {
    subtotal: fromMinor(subtotal, currency),
    discountTotal: fromMinor(discount, currency),
    total: fromMinor(subtotal - discount, currency),
    lines: out,
  };
}

/** Sum of signed payment amounts in minor units. */
export function paymentsTotalMinor(payments: { amount: string }[], currency: string): number {
  return payments.reduce((sum, p) => sum + toMinor(p.amount, currency), 0);
}

/** Change to hand back for a cash payment where the customer tendered more. */
export function changeDue(amount: string, tendered: string | undefined, currency: string): string {
  if (!tendered) return fromMinor(0, currency);
  return fromMinor(Math.max(0, toMinor(tendered, currency) - toMinor(amount, currency)), currency);
}
