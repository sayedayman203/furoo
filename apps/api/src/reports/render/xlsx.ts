import ExcelJS from 'exceljs';
import { minorUnits, type ReportResult } from '@mbr/shared';
import type { RenderMeta } from './pdf';

/**
 * Excel export. Money stays a real number cell (so the owner can keep
 * calculating) with the currency's decimals; every row keeps its currency
 * column and the totals are one row per currency. Arabic sheets are RTL.
 */
export async function renderXlsx(report: ReportResult, meta: RenderMeta): Promise<Buffer> {
  const rtl = meta.locale === 'ar';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Furoo';
  wb.created = meta.generatedAt;
  const title = rtl ? report.titleAr : report.titleEn;
  const ws = wb.addWorksheet(title.slice(0, 31), { views: [{ rightToLeft: rtl, state: 'frozen', ySplit: 5 }] });

  const p = report.params;
  ws.addRow([meta.companyName]);
  ws.addRow([title]).font = { bold: true, size: 14, color: { argb: 'FF0F766E' } };
  ws.addRow([
    meta.dated ? `${rtl ? 'الفترة' : 'Period'}: ${p.from} - ${p.to}` : `${rtl ? 'حتى' : 'As of'}: ${meta.generatedAt.toISOString().slice(0, 10)}`,
    `${rtl ? 'النطاق' : 'Scope'}: ${meta.scopeLabel}`,
  ]);
  ws.addRow([]);
  const head = ws.addRow(report.columns.map((c) => (rtl ? c.ar : c.en)));
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });

  const fmt = (currency: unknown) => {
    const d = minorUnits(typeof currency === 'string' && currency ? currency : 'EGP');
    return d ? `#,##0.${'0'.repeat(d)}` : '#,##0';
  };

  for (const r of report.rows) {
    const row = ws.addRow(
      report.columns.map((c) => {
        const v = r[c.key];
        if (v === null || v === undefined) return null;
        return c.type === 'money' || c.type === 'number' ? Number(v) : v;
      }),
    );
    report.columns.forEach((c, i) => {
      if (c.type === 'money') row.getCell(i + 1).numFmt = fmt(r.currency);
    });
  }

  for (const tot of report.totals) {
    const row = ws.addRow(
      report.columns.map((c, i) => {
        if (i === 0) return `${rtl ? 'الإجمالي' : 'Total'}${tot.currency ? ' ' + tot.currency : ''}`;
        if (c.key === 'currency') return tot.currency;
        const v = tot.values[c.key];
        return v === undefined || v === null ? null : Number(v);
      }),
    );
    row.font = { bold: true };
    report.columns.forEach((c, i) => {
      row.getCell(i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCCFBF1' } };
      if (c.type === 'money') row.getCell(i + 1).numFmt = fmt(tot.currency);
    });
  }
  if (report.truncated)
    ws.addRow([rtl ? 'تم تصدير أول 5000 صف فقط' : 'Only the first 5,000 rows were exported']).font = { color: { argb: 'FFB91C1C' } };

  ws.columns.forEach((column, i) => {
    const c = report.columns[i];
    if (!c) return;
    column.width =
      c.type === 'text' ? (['product', 'description', 'branch', 'cashier', 'category'].includes(c.key) ? 32 : 16) : c.type === 'datetime' ? 18 : 14;
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
