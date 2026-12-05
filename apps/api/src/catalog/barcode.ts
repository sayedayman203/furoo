/**
 * Internal EAN-13 barcodes for unlabelled stock. Prefix "20"-"29" is reserved by
 * GS1 for in-store use, so these never collide with manufacturer barcodes.
 */
export function internalEan13(sequence: number | bigint, prefix = '20'): string {
  const body = prefix + String(sequence).padStart(12 - prefix.length, '0');
  if (body.length !== 12) throw new Error(`Barcode sequence overflow: ${sequence}`);
  return body + ean13CheckDigit(body);
}

export function ean13CheckDigit(first12: string): string {
  const sum = [...first12].reduce((acc, ch, i) => acc + Number(ch) * (i % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === code[12];
}
