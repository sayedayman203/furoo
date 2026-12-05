import { fromMinor, toMinor } from '../pos/money.js';

/**
 * Cashbox maths (SRS 6.1), shared by the API and the back office so the
 * figures a manager sees before confirming are the ones the server records.
 *
 * A branch cashbox is a ledger of movements inside open-ended PERIODS. A
 * period starts with the cash carried over from the previous one, collects
 * the cash of every cashier shift that closes, pays expenses, and ends when
 * the manager counts the box and remits cash to head office or the bank.
 * All amounts are decimal strings computed in minor units (no float drift).
 */

export const CASHBOX_MOVEMENT_KINDS = ['opening', 'shift_close', 'expense', 'count_variance', 'remittance', 'remittance_reversal'] as const;
export type CashboxMovementKind = (typeof CASHBOX_MOVEMENT_KINDS)[number];

/** Expected cash in the box = sum of the period's movements. */
export function cashboxBalance(movements: readonly { amount: string }[], currency: string): string {
  return fromMinor(
    movements.reduce((s, m) => s + toMinor(m.amount, currency), 0),
    currency,
  );
}

/**
 * Cash a closed shift hands to the cashbox: what was counted in the drawer
 * minus the opening float, which stays in the drawer for the next shift.
 * (Refunds paid in cash are already inside the count.)
 */
export function shiftCashToCashbox(countedCash: string, openingFloat: string, currency: string): string {
  return fromMinor(toMinor(countedCash, currency) - toMinor(openingFloat, currency), currency);
}

export interface PeriodCloseResult {
  expected: string;
  counted: string;
  /** counted - expected: negative = shortage, positive = surplus. */
  variance: string;
  remitted: string;
  /** Stays in the box and opens the next period. */
  carriedOver: string;
}

export class CashboxMathError extends Error {
  constructor(
    readonly code: 'NEGATIVE_AMOUNT' | 'REMIT_EXCEEDS_COUNT',
    message: string,
  ) {
    super(message);
  }
}

/** Counting the box at close: variance, what leaves, what carries over. */
export function closePeriod(input: { expected: string; counted: string; remit: string; currency: string }): PeriodCloseResult {
  const c = input.currency;
  const expected = toMinor(input.expected, c);
  const counted = toMinor(input.counted, c);
  const remit = toMinor(input.remit, c);
  if (counted < 0 || remit < 0) throw new CashboxMathError('NEGATIVE_AMOUNT', 'Amounts cannot be negative');
  if (remit > counted) throw new CashboxMathError('REMIT_EXCEEDS_COUNT', 'You cannot remit more cash than was counted');
  return {
    expected: fromMinor(expected, c),
    counted: fromMinor(counted, c),
    variance: fromMinor(counted - expected, c),
    remitted: fromMinor(remit, c),
    carriedOver: fromMinor(counted - remit, c),
  };
}

export interface ExpenseLimits {
  /** Largest single expense the branch may pay without approval (null = no limit). */
  perExpense: string | null;
  /** Total the branch may spend in a calendar month without approval (null = no limit). */
  monthly: string | null;
}

export interface LimitCheck {
  overPerExpense: boolean;
  overMonthly: boolean;
  /** Month-to-date spending including this expense. */
  monthTotal: string;
}

/** FR-EXP-02: is this expense above the branch limits? (Approved/paid expenses count towards the month.) */
export function checkExpenseLimits(amount: string, monthSpent: string, limits: ExpenseLimits | null, currency: string): LimitCheck {
  const a = toMinor(amount, currency);
  const month = toMinor(monthSpent, currency) + a;
  return {
    overPerExpense: !!limits?.perExpense && a > toMinor(limits.perExpense, currency),
    overMonthly: !!limits?.monthly && month > toMinor(limits.monthly, currency),
    monthTotal: fromMinor(month, currency),
  };
}

/** Remittance received at the other end vs what the branch sent. */
export function remittanceDifference(sent: string, received: string, currency: string): string {
  return fromMinor(toMinor(received, currency) - toMinor(sent, currency), currency);
}
