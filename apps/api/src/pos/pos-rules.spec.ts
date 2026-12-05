/**
 * The till maths and rules live in @mbr/shared so the POS (offline) and the
 * API (on sync) run the very same code. These tests pin that behaviour.
 */
import {
  buildReceipt,
  changeDue,
  checkAfterSales,
  checkDiscount,
  checkUnlinkedReturn,
  computeTotals,
  fromMinor,
  offlineStatus,
  percentOf,
  saleSchema,
  summariseShift,
  tenantSettingsSchema,
  toMinor,
  type AfterSalesCheck,
} from '@mbr/shared';

const settings = tenantSettingsSchema.parse({});
const uuid = () => crypto.randomUUID();

describe('money', () => {
  it('converts between decimal strings and minor units per currency', () => {
    expect(toMinor('349.5', 'EGP')).toBe(34950);
    expect(toMinor('549.000', 'EGP')).toBe(54900); // numeric(14,3) from Postgres
    expect(toMinor('1.250', 'KWD')).toBe(1250);
    expect(toMinor('-12.30', 'SAR')).toBe(-1230);
    expect(fromMinor(-1230, 'SAR')).toBe('-12.30');
    expect(fromMinor(1250, 'KWD')).toBe('1.250');
    expect(() => toMinor('1.005', 'EGP')).toThrow();
    expect(() => toMinor('abc', 'EGP')).toThrow();
  });

  it('rounds percentages half-up away from zero, symmetrically for refunds', () => {
    expect(percentOf(999, 12.5)).toBe(125); // 124.875
    expect(percentOf(-999, 12.5)).toBe(-125);
    expect(percentOf(1000, 0)).toBe(0);
  });
});

describe('sale totals', () => {
  it('prices a sale with per-line discounts', () => {
    const t = computeTotals(
      [
        { qty: 2, unitPrice: '549.00', discountPct: 10 },
        { qty: 1, unitPrice: '299.00', discountPct: 0 },
      ],
      'EGP',
    );
    expect(t).toEqual({
      subtotal: '1397.00',
      discountTotal: '109.80',
      total: '1287.20',
      lines: [
        { discountAmount: '109.80', lineTotal: '988.20' },
        { discountAmount: '0.00', lineTotal: '299.00' },
      ],
    });
  });

  it('an exchange total is exactly the price difference (both directions)', () => {
    const up = computeTotals(
      [
        { qty: -1, unitPrice: '549.00', discountPct: 10 },
        { qty: 1, unitPrice: '799.00', discountPct: 0 },
      ],
      'EGP',
    );
    expect(up.total).toBe('304.90'); // customer pays 799 - 494.10
    const down = computeTotals(
      [
        { qty: -1, unitPrice: '129.00', discountPct: 0 },
        { qty: 1, unitPrice: '89.00', discountPct: 0 },
      ],
      'SAR',
    );
    expect(down.total).toBe('-40.00'); // customer receives 40
  });

  it('computes change for cash', () => {
    expect(changeDue('287.20', '300', 'EGP')).toBe('12.80');
    expect(changeDue('287.20', undefined, 'EGP')).toBe('0.00');
  });
});

describe('sale document schema', () => {
  const base = { id: uuid(), receiptNo: 'CAI-CS-01-00001', shiftId: uuid(), cashierId: uuid(), payments: [] };
  const line = (qty: number) => ({ id: uuid(), variantId: uuid(), qty, unitPrice: '10.00', discountPct: 0 });

  it('requires line signs to match the kind', () => {
    expect(saleSchema.safeParse({ ...base, kind: 'sale', lines: [line(1)] }).success).toBe(true);
    expect(saleSchema.safeParse({ ...base, kind: 'sale', lines: [line(-1)] }).success).toBe(false);
    expect(saleSchema.safeParse({ ...base, kind: 'return', lines: [line(-1)] }).success).toBe(true);
    expect(saleSchema.safeParse({ ...base, kind: 'return', lines: [line(1), line(-1)] }).success).toBe(false);
    expect(saleSchema.safeParse({ ...base, kind: 'exchange', lines: [line(1), line(-1)], originalSaleId: uuid() }).success).toBe(true);
  });

  it('an exchange must reference the original sale', () => {
    expect(saleSchema.safeParse({ ...base, kind: 'exchange', lines: [line(1), line(-1)] }).success).toBe(false);
  });

  it('accepts only cash, card and e-wallet (no credit)', () => {
    const doc = { ...base, kind: 'sale', lines: [line(1)] };
    expect(saleSchema.safeParse({ ...doc, payments: [{ method: 'card', amount: '10.00' }] }).success).toBe(true);
    expect(saleSchema.safeParse({ ...doc, payments: [{ method: 'credit', amount: '10.00' }] }).success).toBe(false);
  });
});

describe('discount caps', () => {
  it('allows discounts up to the product cap for permitted cashiers', () => {
    expect(checkDiscount(0, 20, false)).toEqual([]);
    expect(checkDiscount(20, 20, true)).toEqual([]);
    expect(checkDiscount(25, 20, true)).toEqual(['DISCOUNT_OVER_LIMIT']);
    expect(checkDiscount(5, 20, false)).toEqual(['DISCOUNT_NOT_PERMITTED']);
  });
});

describe('returns and exchanges', () => {
  const now = new Date('2026-12-05T10:00:00Z');
  const check = (over: Partial<AfterSalesCheck>) =>
    checkAfterSales({
      kind: 'return',
      original: { locationId: 'A', currency: 'EGP', occurredAt: '2026-12-01T10:00:00Z' },
      here: { locationId: 'A', currency: 'EGP' },
      now,
      product: { isReturnable: true, isExchangeable: true },
      soldQty: 2,
      alreadyReturnedQty: 0,
      requestedQty: 1,
      settings,
      ...over,
    });

  it('allows a return within the window at the selling branch', () => {
    expect(check({})).toEqual([]);
  });

  it('enforces the return window (14 days) and exchange window (30 days) separately', () => {
    const old = { locationId: 'A', currency: 'EGP', occurredAt: '2026-11-10T10:00:00Z' }; // 25 days
    expect(check({ original: old })).toEqual(['WINDOW_EXPIRED']);
    expect(check({ kind: 'exchange', original: old })).toEqual([]);
  });

  it('returns default to the selling branch only; exchanges allow any branch in the same currency', () => {
    const elsewhere = { locationId: 'B', currency: 'EGP' };
    expect(check({ here: elsewhere })).toEqual(['OTHER_BRANCH']);
    expect(check({ kind: 'exchange', here: elsewhere })).toEqual([]);
    expect(check({ kind: 'exchange', here: { locationId: 'C', currency: 'SAR' } })).toEqual(['CURRENCY_MISMATCH']);
    const strict = tenantSettingsSchema.parse({ exchanges: { allowAnyBranch: false } });
    expect(check({ kind: 'exchange', here: elsewhere, settings: strict })).toEqual(['OTHER_BRANCH']);
  });

  it('never returns more than was sold across several returns', () => {
    expect(check({ alreadyReturnedQty: 1, requestedQty: 1 })).toEqual([]);
    expect(check({ alreadyReturnedQty: 2, requestedQty: 1 })).toEqual(['QTY_EXCEEDED']);
  });

  it('honours the product flags', () => {
    expect(check({ product: { isReturnable: false, isExchangeable: true } })).toEqual(['NOT_RETURNABLE']);
    expect(check({ kind: 'exchange', product: { isReturnable: false, isExchangeable: false } })).toEqual(['NOT_EXCHANGEABLE']);
  });

  it('a return without a receipt depends on the tenant setting', () => {
    expect(checkUnlinkedReturn(settings)).toEqual(['RECEIPT_REQUIRED']);
    expect(checkUnlinkedReturn(tenantSettingsSchema.parse({ returns: { receiptRequired: false } }))).toEqual([]);
  });
});

describe('shift maths', () => {
  it('expected cash = float + cash sales - cash refunds; card/e-wallet excluded', () => {
    const s = summariseShift(
      '1000.00',
      [
        { method: 'cash', amount: '549.00' },
        { method: 'card', amount: '799.00' },
        { method: 'cash', amount: '-299.00' },
        { method: 'ewallet', amount: '120.50' },
      ],
      '1215.00',
      'EGP',
    );
    expect(s).toEqual({
      openingFloat: '1000.00',
      byMethod: { cash: '250.00', card: '799.00', ewallet: '120.50' },
      expectedCash: '1250.00',
      countedCash: '1215.00',
      variance: '-35.00',
    });
  });

  it('variance is null until the drawer is counted, and zero when it matches', () => {
    expect(summariseShift('300', [], null, 'SAR').variance).toBeNull();
    expect(summariseShift('300', [{ method: 'cash', amount: '89' }], '389', 'SAR').variance).toBe('0.00');
  });
});

describe('offline thresholds', () => {
  const t = { alertAfterHours: 24, lockAfterHours: 72 };
  const now = new Date('2026-12-05T12:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it('ok -> alert -> locked as time without a sync passes', () => {
    expect(offlineStatus(ago(1), now, t).level).toBe('ok');
    expect(offlineStatus(ago(24), now, t).level).toBe('alert');
    expect(offlineStatus(ago(71.9), now, t).level).toBe('alert');
    expect(offlineStatus(ago(72), now, t).level).toBe('locked');
  });

  it('reports when the lock will happen', () => {
    expect(offlineStatus(ago(10), now, t).lockAt).toBe(new Date(ago(10).getTime() + 72 * 3_600_000).toISOString());
  });

  it('a till that never synced is locked', () => {
    expect(offlineStatus(null, now, t).level).toBe('locked');
  });
});

describe('receipt', () => {
  const data = {
    tenantName: 'Nile Threads',
    branch: { code: 'CAI-CS', nameEn: 'City Stars', nameAr: 'سيتي ستارز' },
    receiptNo: 'CAI-CS-01-00042',
    kind: 'sale' as const,
    occurredAt: '2026-12-05T10:00:00Z',
    cashierName: 'Omar Hassan',
    customer: { name: 'Hana', mobile: '01001234567' },
    currency: 'EGP',
    originalReceiptNo: null,
    lines: [
      {
        nameEn: 'Polo',
        nameAr: 'بولو',
        size: 'M',
        colourEn: 'Navy',
        colourAr: 'كحلي',
        barcode: '2000000000015',
        qty: 1,
        unitPrice: '549.00',
        discountPct: 10,
        discountAmount: '54.90',
        lineTotal: '494.10',
      },
    ],
    subtotal: '549.00',
    discountTotal: '54.90',
    total: '494.10',
    payments: [{ method: 'cash' as const, amount: '494.10', tendered: '500.00' }],
  };

  it('honours the tenant receipt fields', () => {
    const all = JSON.stringify(buildReceipt(data, settings, 'en'));
    expect(all).toContain('Omar Hassan');
    expect(all).toContain('CAI-CS-01-00042');
    const minimal = JSON.stringify(buildReceipt(data, { ...settings, receipt: { ...settings.receipt, fields: [] } }, 'en'));
    expect(minimal).not.toContain('Omar Hassan');
    expect(minimal).not.toContain('01001234567');
    expect(minimal).toContain('494.10');
  });

  it('renders Arabic labels right-to-left', () => {
    const doc = buildReceipt(data, settings, 'ar');
    expect(doc.dir).toBe('rtl');
  });
});
