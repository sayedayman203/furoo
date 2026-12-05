import { fromMinor, toMinor } from './money.js';

/**
 * Cashier shift arithmetic (SRS FR-POS-06). A shift opens with a cash float;
 * on close the cashier counts the drawer and the system compares that with
 * what should be there: float + every cash movement of the shift (sales add,
 * refunds subtract). Card and e-wallet money never sits in the drawer.
 */
export type PaymentMethod = 'cash' | 'card' | 'ewallet';

export interface ShiftSummary {
  openingFloat: string;
  byMethod: Record<PaymentMethod, string>;
  expectedCash: string;
  countedCash: string | null;
  /** counted - expected: negative = shortage, positive = overage. */
  variance: string | null;
}

export function summariseShift(
  openingFloat: string,
  payments: { method: PaymentMethod; amount: string }[],
  countedCash: string | null,
  currency: string,
): ShiftSummary {
  const sums: Record<PaymentMethod, number> = { cash: 0, card: 0, ewallet: 0 };
  for (const p of payments) sums[p.method] += toMinor(p.amount, currency);
  const expected = toMinor(openingFloat, currency) + sums.cash;
  return {
    openingFloat: fromMinor(toMinor(openingFloat, currency), currency),
    byMethod: {
      cash: fromMinor(sums.cash, currency),
      card: fromMinor(sums.card, currency),
      ewallet: fromMinor(sums.ewallet, currency),
    },
    expectedCash: fromMinor(expected, currency),
    countedCash: countedCash === null ? null : fromMinor(toMinor(countedCash, currency), currency),
    variance: countedCash === null ? null : fromMinor(toMinor(countedCash, currency) - expected, currency),
  };
}
