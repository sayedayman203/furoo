import { CashboxMathError, cashboxBalance, checkExpenseLimits, closePeriod, remittanceDifference, shiftCashToCashbox } from '@mbr/shared';
import { visualSegments } from '../reports/render/bidi';

describe('cashbox maths (shared with the UI)', () => {
  it('a closed shift puts its counted cash minus the float that stays in the drawer into the box', () => {
    expect(shiftCashToCashbox('3450.50', '1000.00', 'EGP')).toBe('2450.50');
    expect(shiftCashToCashbox('800', '1000', 'EGP')).toBe('-200.00'); // the drawer was short of its own float
  });

  it('the balance is the exact sum of the ledger, in minor units (no float drift)', () => {
    const lines = Array.from({ length: 10 }, () => ({ amount: '0.10' }));
    expect(cashboxBalance(lines, 'EGP')).toBe('1.00');
    expect(cashboxBalance([{ amount: '500' }, { amount: '-120.75' }, { amount: '2450.5' }], 'SAR')).toBe('2829.75');
  });

  it('closing: variance is counted - expected, the rest of the count carries over', () => {
    expect(closePeriod({ expected: '10000', counted: '9850', remit: '9000', currency: 'EGP' })).toEqual({
      expected: '10000.00',
      counted: '9850.00',
      variance: '-150.00',
      remitted: '9000.00',
      carriedOver: '850.00',
    });
    expect(closePeriod({ expected: '100', counted: '110', remit: '110', currency: 'SAR' })).toMatchObject({ variance: '10.00', carriedOver: '0.00' });
  });

  it('refuses to remit more than was counted, or negative amounts', () => {
    expect(() => closePeriod({ expected: '100', counted: '90', remit: '95', currency: 'EGP' })).toThrow(CashboxMathError);
    expect(() => closePeriod({ expected: '100', counted: '-1', remit: '0', currency: 'EGP' })).toThrow(CashboxMathError);
  });

  it('expense limits: per expense, and month-to-date including this expense', () => {
    const limits = { perExpense: '2000', monthly: '8000' };
    expect(checkExpenseLimits('2000', '0', limits, 'EGP')).toEqual({ overPerExpense: false, overMonthly: false, monthTotal: '2000.00' });
    expect(checkExpenseLimits('2000.01', '0', limits, 'EGP').overPerExpense).toBe(true);
    expect(checkExpenseLimits('1500', '7000', limits, 'EGP')).toEqual({ overPerExpense: false, overMonthly: true, monthTotal: '8500.00' });
    expect(checkExpenseLimits('99999', '99999', null, 'EGP')).toMatchObject({ overPerExpense: false, overMonthly: false });
    expect(checkExpenseLimits('600', '0', { perExpense: null, monthly: '500' }, 'SAR').overMonthly).toBe(true);
  });

  it('remittance difference is received - sent (negative = arrived short)', () => {
    expect(remittanceDifference('5000', '4980', 'SAR')).toBe('-20.00');
    expect(remittanceDifference('5000', '5000', 'EGP')).toBe('0.00');
  });
});

describe('PDF bidi layout', () => {
  const texts = (s: { text: string }[]) => s.map((x) => x.text);

  it('an Arabic line is laid out right-to-left, word by word', () => {
    expect(texts(visualSegments('مبيعات الفروع', 'rtl'))).toEqual(['الفروع', 'مبيعات']);
  });

  it('a Latin code inside Arabic stays one left-to-right run, in the right place', () => {
    const seg = visualSegments('فرع CAI-CS سيتي ستارز', 'rtl');
    expect(texts(seg)).toEqual(['ستارز', 'سيتي', 'CAI-CS', 'فرع']);
    expect(seg.map((s) => s.arabic)).toEqual([true, true, false, true]);
  });

  it('several Latin words keep their order; English lines are untouched', () => {
    expect(texts(visualSegments('الإجمالي EGP 1,250.00', 'rtl'))).toEqual(['EGP 1,250.00', 'الإجمالي']);
    expect(texts(visualSegments('Sales by branch', 'ltr'))).toEqual(['Sales by branch']);
  });

  it('an Arabic name in an English line is reversed as a run, not as a whole line', () => {
    expect(texts(visualSegments('Branch مدينة نصر total', 'ltr'))).toEqual(['Branch', 'نصر', 'مدينة', 'total']);
  });

  it('neutral punctuation between two Arabic words stays inside the Arabic run', () => {
    expect(texts(visualSegments('نقدي - بطاقة', 'rtl'))).toEqual(['بطاقة', '-', 'نقدي']);
  });
});
