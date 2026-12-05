import type { TenantSettings } from '../tenant-settings.js';

/**
 * Till rules (SRS FR-POS-04, FR-RET-01..03). Pure functions, evaluated by the
 * POS before it lets the cashier proceed and again by the API on sync. On
 * sync a breach never rejects the sale (it already happened in the shop); it
 * raises an alert for the branch manager instead.
 */

export type RuleViolation =
  | 'DISCOUNT_OVER_LIMIT'
  | 'DISCOUNT_NOT_PERMITTED'
  | 'NOT_RETURNABLE'
  | 'NOT_EXCHANGEABLE'
  | 'WINDOW_EXPIRED'
  | 'OTHER_BRANCH'
  | 'CURRENCY_MISMATCH'
  | 'QTY_EXCEEDED'
  | 'RECEIPT_REQUIRED';

export function checkDiscount(discountPct: number, maxDiscountPct: number, mayDiscount: boolean): RuleViolation[] {
  if (discountPct <= 0) return [];
  const out: RuleViolation[] = [];
  if (!mayDiscount) out.push('DISCOUNT_NOT_PERMITTED');
  if (discountPct > maxDiscountPct) out.push('DISCOUNT_OVER_LIMIT');
  return out;
}

export type AfterSalesKind = 'return' | 'exchange';

export interface AfterSalesCheck {
  kind: AfterSalesKind;
  /** The sale the goods were bought in. */
  original: { locationId: string; currency: string; occurredAt: string | Date };
  /** Where the return/exchange is happening now. */
  here: { locationId: string; currency: string };
  now: Date;
  product: { isReturnable: boolean; isExchangeable: boolean };
  soldQty: number;
  /** Quantity of this line already brought back by earlier returns/exchanges. */
  alreadyReturnedQty: number;
  requestedQty: number;
  settings: Pick<TenantSettings, 'returns' | 'exchanges'>;
}

const DAY_MS = 86_400_000;

/** Whether one original sale line may be brought back. Empty array = allowed. */
export function checkAfterSales(c: AfterSalesCheck): RuleViolation[] {
  const out: RuleViolation[] = [];
  const rules = c.kind === 'return' ? c.settings.returns : c.settings.exchanges;

  if (c.kind === 'return' && !c.product.isReturnable) out.push('NOT_RETURNABLE');
  if (c.kind === 'exchange' && !c.product.isExchangeable) out.push('NOT_EXCHANGEABLE');

  const ageMs = c.now.getTime() - new Date(c.original.occurredAt).getTime();
  if (ageMs > rules.windowDays * DAY_MS) out.push('WINDOW_EXPIRED');

  if (c.original.locationId !== c.here.locationId) {
    if (!rules.allowAnyBranch) out.push('OTHER_BRANCH');
    // Money never crosses currencies: an EGP sale cannot be refunded in SAR.
    else if (c.original.currency !== c.here.currency) out.push('CURRENCY_MISMATCH');
  }

  if (c.requestedQty + c.alreadyReturnedQty > c.soldQty) out.push('QTY_EXCEEDED');
  return out;
}

/** A return without the original receipt (only when the tenant allows it). */
export function checkUnlinkedReturn(settings: Pick<TenantSettings, 'returns'>): RuleViolation[] {
  return settings.returns.receiptRequired ? ['RECEIPT_REQUIRED'] : [];
}
