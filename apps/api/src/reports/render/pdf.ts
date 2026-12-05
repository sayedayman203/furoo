import PDFDocument from 'pdfkit';
import { join } from 'node:path';
import type { ReportCell, ReportColumn, ReportResult } from '@mbr/shared';
import { visualSegments } from './bidi';

const FONTS_DIR = join(__dirname, '..', '..', '..', 'assets', 'fonts');

export interface RenderMeta {
  companyName: string;
  locale: 'ar' | 'en';
  generatedAt: Date;
  scopeLabel: string;
  /** false: a snapshot report (stock on hand) - show "as of" instead of a range. */
  dated: boolean;
}

const L = {
  ar: {
    period: 'الفترة',
    generated: 'تاريخ الإصدار',
    scope: 'النطاق',
    total: 'الإجمالي',
    page: 'صفحة',
    of: 'من',
    truncated: 'تم عرض أول 5000 صف فقط',
    none: 'لا توجد بيانات لهذه الفترة',
    asOf: 'حتى',
    to: 'إلى',
  },
  en: {
    period: 'Period',
    generated: 'Generated',
    scope: 'Scope',
    total: 'Total',
    page: 'Page',
    of: 'of',
    truncated: 'Only the first 5,000 rows are shown',
    none: 'No data for this period',
    asOf: 'As of',
    to: 'to',
  },
};

export function formatCell(v: ReportCell, col: ReportColumn): string {
  if (v === null || v === undefined || v === '') return '';
  if (col.type === 'money') {
    const n = Number(v);
    const [i, f = ''] = String(v).replace('-', '').split('.');
    return `${n < 0 ? '-' : ''}${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${f ? '.' + f : ''}`;
  }
  if (col.type === 'number') return Number(v).toLocaleString('en-US');
  return String(v);
}

/**
 * A4 PDF of a report. Arabic reports are laid out right-to-left: the first
 * column is on the right, text is right-aligned, and every line goes through
 * the bidi helper so Arabic words, Latin codes and numbers keep their order.
 * Fonts: Noto Sans Arabic + Noto Sans (OFL), bundled in assets/fonts.
 */
export async function renderPdf(report: ReportResult, meta: RenderMeta): Promise<Buffer> {
  const rtl = meta.locale === 'ar';
  const t = L[meta.locale];
  const landscape = report.columns.length > 7;
  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margin: 36,
    bufferPages: true,
    info: { Title: rtl ? report.titleAr : report.titleEn, Creator: 'Furoo' },
  });
  doc.registerFont('ar', join(FONTS_DIR, 'NotoSansArabic-Regular.ttf'));
  doc.registerFont('ar-bold', join(FONTS_DIR, 'NotoSansArabic-Bold.ttf'));
  doc.registerFont('latin', join(FONTS_DIR, 'NotoSans-Regular.ttf'));
  doc.registerFont('latin-bold', join(FONTS_DIR, 'NotoSans-Bold.ttf'));

  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const bottom = doc.page.height - doc.page.margins.bottom - 18;

  /** Width of a line drawn with mixed fonts at `size`. */
  const measure = (text: string, size: number, bold = false) =>
    visualSegments(text, rtl ? 'rtl' : 'ltr').reduce((w, s, i) => {
      doc.font(s.arabic ? (bold ? 'ar-bold' : 'ar') : bold ? 'latin-bold' : 'latin').fontSize(size);
      return w + doc.widthOfString(s.text) + (i ? doc.widthOfString(' ') : 0);
    }, 0);

  /** Draws one line inside [x, x+w], shrinking then truncating to fit. align: start = right in RTL. */
  const line = (
    text: string,
    x: number,
    y: number,
    w: number,
    opts: { size: number; bold?: boolean; align?: 'start' | 'end' | 'center'; color?: string },
  ) => {
    let size = opts.size;
    let str = text;
    while (measure(str, size, opts.bold) > w && size > 6) size -= 0.5;
    // Neither font is guaranteed to carry U+2026, so truncate with a separate ".." word (Latin font).
    while (measure(str, size, opts.bold) > w && str.length > 3)
      str =
        str
          .replace(/ \.\.$/, '')
          .slice(0, -1)
          .trimEnd() + ' ..';
    const segs = visualSegments(str, rtl ? 'rtl' : 'ltr');
    const total = measure(str, size, opts.bold);
    const align = opts.align ?? 'start';
    const atRight = (align === 'start') === rtl;
    let cx = align === 'center' ? x + (w - total) / 2 : atRight ? x + w - total : x;
    doc.fillColor(opts.color ?? '#1f2937');
    segs.forEach((s, i) => {
      doc.font(s.arabic ? (opts.bold ? 'ar-bold' : 'ar') : opts.bold ? 'latin-bold' : 'latin').fontSize(size);
      if (i) cx += doc.widthOfString(' ');
      // Both fonts share the ALPHABETIC baseline (their ascenders differ, so top-aligning them would not line up).
      doc.text(s.text, cx, y + size, { lineBreak: false, baseline: 'alphabetic' });
      cx += doc.widthOfString(s.text);
    });
  };

  // ---- header
  let y = doc.page.margins.top;
  line(meta.companyName, left, y, width, { size: 10, color: '#6b7280' });
  y += 16;
  line(rtl ? report.titleAr : report.titleEn, left, y, width, { size: 18, bold: true, color: '#0f766e' });
  y += 30;
  const p = report.params;
  const period = !meta.dated ? `${t.asOf} ${meta.generatedAt.toISOString().slice(0, 10)}` : p.from === p.to ? p.from : `${p.from} ${t.to} ${p.to}`;
  const metaLine = [
    `${t.period}: ${period}`,
    `${t.scope}: ${meta.scopeLabel}`,
    `${t.generated}: ${meta.generatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
  ].join('   |   ');
  line(metaLine, left, y, width, { size: 9, color: '#4b5563' });
  y += 20;

  // ---- table geometry: text columns get more room than numbers.
  const weights = report.columns.map((c) =>
    c.type === 'text' ? (['product', 'description', 'branch', 'cashier', 'category'].includes(c.key) ? 2.2 : 1.3) : c.type === 'datetime' ? 1.4 : 1,
  );
  const sumW = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w / sumW) * width);
  // x of each column in logical order (RTL: first column on the right).
  const xs: number[] = [];
  let acc = 0;
  for (const w of widths) {
    xs.push(rtl ? right - acc - w : left + acc);
    acc += w;
  }
  const rowH = 18;
  const pad = 4;

  const header = () => {
    doc.rect(left, y, width, rowH + 2).fill('#0f766e');
    report.columns.forEach((c, i) =>
      line(rtl ? c.ar : c.en, xs[i]! + pad, y + 4, widths[i]! - 2 * pad, {
        size: 8.5,
        bold: true,
        color: '#ffffff',
        align: c.type === 'text' ? 'start' : 'center',
      }),
    );
    y += rowH + 2;
  };
  const newPageIfNeeded = () => {
    if (y + rowH <= bottom) return;
    doc.addPage();
    y = doc.page.margins.top;
    header();
  };

  header();
  if (!report.rows.length) {
    line(t.none, left, y + 8, width, { size: 10, color: '#6b7280', align: 'center' });
    y += 30;
  }
  report.rows.forEach((r, n) => {
    newPageIfNeeded();
    if (n % 2) doc.rect(left, y, width, rowH).fill('#f3f4f6');
    report.columns.forEach((c, i) =>
      line(formatCell(r[c.key] ?? null, c), xs[i]! + pad, y + 4, widths[i]! - 2 * pad, {
        size: 8,
        align: c.type === 'money' || c.type === 'number' ? 'end' : 'start',
      }),
    );
    y += rowH;
  });

  // ---- totals, one row per currency (never added across currencies)
  for (const tot of report.totals) {
    newPageIfNeeded();
    doc.rect(left, y, width, rowH).fill('#ccfbf1');
    const label = `${t.total}${tot.currency ? ' ' + tot.currency : ''}`;
    line(label, xs[0]! + pad, y + 4, widths[0]! - 2 * pad, { size: 8.5, bold: true });
    report.columns.forEach((c, i) => {
      if (i === 0 || !(c.key in tot.values)) return;
      line(formatCell(tot.values[c.key] ?? null, c), xs[i]! + pad, y + 4, widths[i]! - 2 * pad, { size: 8.5, bold: true, align: 'end' });
    });
    y += rowH;
  }
  if (report.truncated) {
    newPageIfNeeded();
    line(t.truncated, left, y + 6, width, { size: 8, color: '#b91c1c' });
  }

  // ---- footer page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - doc.page.margins.bottom - 4;
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not add a page
    line(`${t.page} ${i + 1} ${t.of} ${range.count}`, left, fy, width, { size: 8, color: '#9ca3af', align: 'center' });
    doc.page.margins.bottom = saved;
  }
  doc.end();
  return done;
}
