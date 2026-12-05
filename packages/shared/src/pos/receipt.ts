import type { TenantSettings } from '../tenant-settings.js';
import { formatMoney } from './money.js';
import type { PaymentMethod } from './shift.js';

/**
 * Receipt layout as data (SRS 9.3: the format is a tenant setting, not code).
 * `buildReceipt` turns a sale + the tenant's receipt settings into a list of
 * neutral blocks. The POS rasterises those blocks for ESC/POS thermal printers
 * (so Arabic prints correctly on any printer), and both the POS and the back
 * office render the same blocks as HTML for the browser print fallback.
 */
export interface ReceiptData {
  tenantName: string;
  branch: { code: string; nameEn: string; nameAr: string };
  receiptNo: string;
  kind: 'sale' | 'return' | 'exchange';
  occurredAt: string;
  cashierName: string;
  customer?: { name: string; mobile: string } | null;
  currency: string;
  originalReceiptNo?: string | null;
  lines: {
    nameEn: string;
    nameAr: string;
    size: string;
    colourEn: string;
    colourAr: string;
    barcode: string;
    qty: number;
    unitPrice: string;
    discountPct: number;
    discountAmount: string;
    lineTotal: string;
  }[];
  subtotal: string;
  discountTotal: string;
  total: string;
  payments: { method: PaymentMethod; amount: string; tendered?: string | null; change?: string | null }[];
}

export type ReceiptBlock =
  | { type: 'text'; text: string; align?: 'start' | 'center' | 'end'; bold?: boolean; size?: 'sm' | 'md' | 'lg' }
  | { type: 'row'; start: string; end: string; bold?: boolean; size?: 'sm' | 'md' | 'lg' }
  | { type: 'rule' }
  | { type: 'barcode'; value: string }
  | { type: 'feed' };

export interface ReceiptDocument {
  widthMm: 58 | 80;
  dir: 'rtl' | 'ltr';
  blocks: ReceiptBlock[];
}

const L = {
  en: {
    sale: 'Sales receipt',
    return: 'Return receipt',
    exchange: 'Exchange receipt',
    receipt: 'Receipt',
    original: 'Original receipt',
    cashier: 'Cashier',
    customer: 'Customer',
    subtotal: 'Subtotal',
    discount: 'Discount',
    total: 'Total',
    refund: 'Refund due',
    toPay: 'Amount due',
    change: 'Change',
    cash: 'Cash',
    card: 'Card',
    ewallet: 'E-wallet',
    policy: (r: number, x: number) => `Returns within ${r} days, exchanges within ${x} days, with this receipt.`,
  },
  ar: {
    sale: 'فاتورة بيع',
    return: 'فاتورة مرتجع',
    exchange: 'فاتورة استبدال',
    receipt: 'رقم الفاتورة',
    original: 'الفاتورة الأصلية',
    cashier: 'الكاشير',
    customer: 'العميل',
    subtotal: 'الإجمالي قبل الخصم',
    discount: 'الخصم',
    total: 'الإجمالي',
    refund: 'المبلغ المسترد',
    toPay: 'المطلوب سداده',
    change: 'الباقي',
    cash: 'نقدي',
    card: 'بطاقة',
    ewallet: 'محفظة إلكترونية',
    policy: (r: number, x: number) => `الاسترجاع خلال ${r} يوم والاستبدال خلال ${x} يوم بالفاتورة.`,
  },
} as const;

export function buildReceipt(
  data: ReceiptData,
  settings: Pick<TenantSettings, 'receipt' | 'returns' | 'exchanges'>,
  locale: 'ar' | 'en',
): ReceiptDocument {
  const t = L[locale];
  const fmt = (v: string) => formatMoney(v, data.currency, locale);
  const has = (f: TenantSettings['receipt']['fields'][number]) => settings.receipt.fields.includes(f);
  const blocks: ReceiptBlock[] = [];

  blocks.push({ type: 'text', text: data.tenantName, align: 'center', bold: true, size: 'lg' });
  if (settings.receipt.header) blocks.push({ type: 'text', text: settings.receipt.header, align: 'center', size: 'sm' });
  if (has('branch')) blocks.push({ type: 'text', text: locale === 'ar' ? data.branch.nameAr : data.branch.nameEn, align: 'center', size: 'sm' });
  blocks.push({ type: 'rule' });
  blocks.push({ type: 'text', text: t[data.kind], align: 'center', bold: true });
  blocks.push({ type: 'row', start: t.receipt, end: data.receiptNo, size: 'sm' });
  if (data.originalReceiptNo) blocks.push({ type: 'row', start: t.original, end: data.originalReceiptNo, size: 'sm' });
  blocks.push({
    type: 'row',
    start: new Date(data.occurredAt).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB'),
    end: new Date(data.occurredAt).toLocaleTimeString(locale === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' }),
    size: 'sm',
  });
  if (has('cashier')) blocks.push({ type: 'row', start: t.cashier, end: data.cashierName, size: 'sm' });
  if (has('customer') && data.customer)
    blocks.push({ type: 'row', start: t.customer, end: `${data.customer.name} ${data.customer.mobile}`, size: 'sm' });
  blocks.push({ type: 'rule' });

  for (const l of data.lines) {
    const name = locale === 'ar' ? l.nameAr : l.nameEn;
    const variant = has('sizeColour') ? ` ${l.size}/${locale === 'ar' ? l.colourAr : l.colourEn}` : '';
    blocks.push({ type: 'text', text: `${name}${variant}`, bold: true, size: 'sm' });
    blocks.push({ type: 'row', start: `${l.qty} × ${fmt(l.unitPrice)}`, end: fmt(l.lineTotal), size: 'sm' });
    if (has('discount') && l.discountPct > 0)
      blocks.push({ type: 'row', start: `  ${t.discount} ${l.discountPct}%`, end: fmt(l.discountAmount), size: 'sm' });
    if (has('barcode')) blocks.push({ type: 'text', text: l.barcode, size: 'sm' });
  }

  blocks.push({ type: 'rule' });
  if (has('discount') && Number(data.discountTotal) !== 0) {
    blocks.push({ type: 'row', start: t.subtotal, end: fmt(data.subtotal) });
    blocks.push({ type: 'row', start: t.discount, end: fmt(data.discountTotal) });
  }
  const totalLabel = data.kind === 'sale' ? t.total : Number(data.total) < 0 ? t.refund : t.toPay;
  blocks.push({ type: 'row', start: totalLabel, end: fmt(data.total), bold: true, size: 'lg' });
  for (const p of data.payments) {
    blocks.push({ type: 'row', start: t[p.method], end: fmt(p.tendered ?? p.amount), size: 'sm' });
    if (p.change && Number(p.change) > 0) blocks.push({ type: 'row', start: t.change, end: fmt(p.change), size: 'sm' });
  }
  blocks.push({ type: 'rule' });
  if (has('returnPolicy')) {
    blocks.push({ type: 'text', text: t.policy(settings.returns.windowDays, settings.exchanges.windowDays), align: 'center', size: 'sm' });
  }
  if (settings.receipt.footer) blocks.push({ type: 'text', text: settings.receipt.footer, align: 'center', size: 'sm' });
  blocks.push({ type: 'barcode', value: data.receiptNo });
  blocks.push({ type: 'feed' });

  return { widthMm: settings.receipt.paperWidthMm, dir: locale === 'ar' ? 'rtl' : 'ltr', blocks };
}

/** Escapes and renders blocks as HTML for `window.print()` (browser fallback). */
export function receiptToHtml(doc: ReceiptDocument): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const size = (s?: string) => (s === 'lg' ? '15px' : s === 'sm' ? '11px' : '12.5px');
  const body = doc.blocks
    .map((b) => {
      switch (b.type) {
        case 'text':
          return `<div style="text-align:${b.align ?? 'start'};font-weight:${b.bold ? 700 : 400};font-size:${size(b.size)}">${esc(b.text)}</div>`;
        case 'row':
          return `<div style="display:flex;justify-content:space-between;gap:8px;font-weight:${b.bold ? 700 : 400};font-size:${size(b.size)}"><span>${esc(b.start)}</span><span>${esc(b.end)}</span></div>`;
        case 'rule':
          return '<hr style="border:0;border-top:1px dashed #000;margin:6px 0">';
        case 'barcode':
          return `<div style="text-align:center;font-family:monospace;letter-spacing:2px;margin-top:6px">${esc(b.value)}</div>`;
        case 'feed':
          return '<div style="height:12px"></div>';
      }
    })
    .join('');
  return `<div dir="${doc.dir}" style="width:${doc.widthMm - 8}mm;font-family:Tahoma,Arial,sans-serif;color:#000;line-height:1.35">${body}</div>`;
}
