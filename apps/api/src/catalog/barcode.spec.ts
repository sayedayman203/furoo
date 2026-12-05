import { ean13CheckDigit, internalEan13, isValidEan13 } from './barcode';

describe('internal EAN-13 barcodes', () => {
  it('computes the GS1 check digit', () => {
    expect(ean13CheckDigit('400638133393')).toBe('1'); // 4006381333931 is a known-valid EAN
  });

  it('builds 13-digit in-store codes that validate', () => {
    const code = internalEan13(42);
    expect(code).toHaveLength(13);
    expect(code.startsWith('20')).toBe(true);
    expect(isValidEan13(code)).toBe(true);
  });

  it('rejects overflowing sequences', () => {
    expect(() => internalEan13(10_000_000_000)).toThrow(/overflow/);
  });
});
