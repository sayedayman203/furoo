import { CURRENCIES, type CurrencyCode } from '../currencies.js';

/**
 * Exact money arithmetic for the till. Amounts travel as decimal strings
 * ("349.50", "-120.00") and are computed as integers in the currency's minor
 * unit, so totals computed on an offline tablet and on the server always match
 * to the last piaster/halala.
 */
export function minorUnits(currency: string): number {
  return CURRENCIES[currency as CurrencyCode]?.minorUnits ?? 2;
}

/** "349.5" -> 34950 (EGP). Throws on malformed input. */
export function toMinor(amount: string | number, currency: string): number {
  const digits = minorUnits(currency);
  const str = typeof amount === 'number' ? amount.toFixed(digits) : amount.trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(str);
  if (!m) throw new Error(`Invalid amount: ${String(amount)}`);
  const [, sign, whole, frac = ''] = m;
  if (frac.length > digits && /[^0]/.test(frac.slice(digits))) throw new Error(`Too many decimals for ${currency}: ${str}`);
  const value = Number(whole) * 10 ** digits + Number(frac.slice(0, digits).padEnd(digits, '0'));
  return sign && value !== 0 ? -value : value;
}

/** 34950 -> "349.50" (EGP). */
export function fromMinor(minor: number, currency: string): string {
  const digits = minorUnits(currency);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 10 ** digits);
  const frac = digits ? '.' + String(abs % 10 ** digits).padStart(digits, '0') : '';
  return `${sign}${whole}${frac}`;
}

/**
 * `amountMinor * pct / 100`, rounded half-up away from zero, computed on
 * integers only (pct is taken to 2 decimals as basis points). A refund of a
 * discounted line therefore mirrors the original discount exactly.
 */
export function percentOf(amountMinor: number, pct: number): number {
  const bp = Math.round(pct * 100); // 12.5% -> 1250
  const n = Math.abs(amountMinor) * bp;
  const q = Math.floor(n / 10_000);
  const rounded = (n % 10_000) * 2 >= 10_000 ? q + 1 : q;
  return amountMinor < 0 ? -rounded : rounded;
}

/** Locale-aware display ("٣٤٩٫٥٠ ج.م." / "EGP 349.50"). */
export function formatMoney(amount: string | number, currency: string, locale: 'ar' | 'en' = 'en'): string {
  const digits = minorUnits(currency);
  const value = typeof amount === 'number' ? amount : Number(amount);
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}
