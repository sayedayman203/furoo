import type { TenantSettings } from '../tenant-settings.js';

/**
 * Barcode labels (SRS 9.3 "label printing"). The layout comes from the tenant's
 * `labels` settings; two outputs share one data shape:
 *  - `ean13Modules` -> SVG bars for the browser print dialog (any printer, Arabic OK)
 *  - `buildTspl`    -> TSPL commands for USB label printers (TSC, Xprinter, ...)
 */
export interface LabelData {
  productName: string;
  size: string;
  colour: string;
  /** Arabic name/colour for the print-dialog path (TSPL fonts are Latin-only). */
  productNameAr?: string;
  colourAr?: string;
  /** Already formatted for the location's currency, e.g. "549.00 EGP"; null = no price list. */
  price: string | null;
  barcode: string;
  sku: string;
  copies: number;
}

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** The 95 modules of an EAN-13 symbol ('1' = bar). Throws on an invalid code. */
export function ean13Modules(code: string): string {
  if (!/^\d{13}$/.test(code) || ean13CheckDigit(code.slice(0, 12)) !== Number(code[12])) throw new Error(`Invalid EAN-13: ${code}`);
  const parity = PARITY[Number(code[0])]!;
  let out = '101';
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? L : G)[Number(code[i])];
  out += '01010';
  for (let i = 7; i <= 12; i++) out += R[Number(code[i])];
  return out + '101';
}

/** TSPL strings are double-quoted; strip what the printer cannot print. */
function tsplText(s: string): string {
  return s
    .replace(/["\\]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

/**
 * TSPL for a run of labels at 203 dpi (8 dots/mm). Built-in printer fonts are
 * Latin-only, so this path prints the English product name; Arabic labels go
 * through the print-dialog path (rendered by the browser).
 */
export function buildTspl(labels: readonly LabelData[], settings: TenantSettings['labels'], dpmm = 8): string {
  const fields = new Set(settings.fields);
  const w = settings.widthMm;
  const h = settings.heightMm;
  const margin = 2 * dpmm;
  const out: string[] = [];
  for (const l of labels) {
    if (l.copies < 1) continue;
    const lines = [`SIZE ${w} mm,${h} mm`, 'GAP 2 mm,0 mm', 'DIRECTION 1', 'CLS'];
    let y = margin;
    if (fields.has('productName')) {
      lines.push(`TEXT ${margin},${y},"2",0,1,1,"${tsplText(l.productName).slice(0, 28)}"`);
      y += 3 * dpmm;
    }
    const meta = [fields.has('size') ? l.size : '', fields.has('colour') ? tsplText(l.colour) : '', fields.has('sku') ? l.sku : '']
      .filter(Boolean)
      .join('  ');
    if (meta) {
      lines.push(`TEXT ${margin},${y},"1",0,1,1,"${tsplText(meta)}"`);
      y += 2.5 * dpmm;
    }
    if (fields.has('barcode')) {
      const barHeight = Math.max(4 * dpmm, Math.round((h - 4) * dpmm - y - (fields.has('price') ? 4 * dpmm : 0)));
      lines.push(`BARCODE ${margin},${Math.round(y)},"EAN13",${barHeight},1,0,2,2,"${l.barcode.slice(0, 12)}"`);
      y += barHeight + 3 * dpmm;
    }
    if (fields.has('price') && l.price) lines.push(`TEXT ${margin},${Math.round(y)},"3",0,1,1,"${tsplText(l.price)}"`);
    lines.push(`PRINT ${l.copies},1`);
    out.push(lines.join('\r\n'));
  }
  return out.join('\r\n') + (out.length ? '\r\n' : '');
}
