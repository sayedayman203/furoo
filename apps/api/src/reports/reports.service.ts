import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import {
  ERROR_CODES,
  fromMinor,
  toMinor,
  type PermissionCode,
  type ReportCell,
  type ReportColumn,
  type ReportKey,
  type ReportParams,
  type ReportResult,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { scopeOf } from '../inventory/scope';
import { AccessService } from '../rbac/access.service';

/** Exports and screens stop at this many rows (and say so). */
export const REPORT_ROW_CAP = 5000;

type Row = Record<string, ReportCell>;

interface ReportDef {
  titleEn: string;
  titleAr: string;
  columns: ReportColumn[];
  /** Uses the date range (stock on hand is "now"). */
  dated: boolean;
  query: (p: { from: string; to: string; locs: 'all' | string[]; limit: number }) => RawBuilder<Row>;
}

const col = (key: string, en: string, ar: string, type: ReportColumn['type'] = 'text', total = false): ReportColumn => ({
  key,
  en,
  ar,
  type,
  ...(total ? { total } : {}),
});

/** `and <alias>.location_id in (...)` unless the user sees every location. */
function inLocs(column: RawBuilder<unknown>, locs: 'all' | string[]): RawBuilder<unknown> {
  if (locs === 'all') return sql``;
  return sql`and ${column} in (${sql.join(locs)})`;
}

/** A timestamp's business day in the location's own time zone. */
const localDay = (ts: string, tz: string) => sql.raw(`((${ts}) at time zone ${tz})::date`);

const DEFS: Record<ReportKey, ReportDef> = {
  sales_by_branch: {
    titleEn: 'Sales by branch',
    titleAr: 'المبيعات حسب الفرع',
    dated: true,
    columns: [
      col('branch', 'Branch', 'الفرع'),
      col('currency', 'Currency', 'العملة'),
      col('receipts', 'Receipts', 'عدد الفواتير', 'number', true),
      col('sales', 'Sales', 'المبيعات', 'money', true),
      col('returns', 'Returns & exchanges', 'المرتجعات والاستبدال', 'money', true),
      col('discounts', 'Discounts', 'الخصومات', 'money', true),
      col('net', 'Net sales', 'صافي المبيعات', 'money', true),
      col('avgBasket', 'Average receipt', 'متوسط الفاتورة', 'money'),
      col('cash', 'Cash', 'نقدي', 'money', true),
      col('card', 'Card', 'بطاقة', 'money', true),
      col('ewallet', 'E-wallet', 'محفظة إلكترونية', 'money', true),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      with s as (
        select s.* from sales s join locations l on l.id = s.location_id
        where ${localDay('s.occurred_at', 'l.timezone')} between ${from}::date and ${to}::date ${inLocs(sql`s.location_id`, locs)}
      ), pay as (
        select p.sale_id, sum(p.amount) filter (where p.method = 'cash') as cash, sum(p.amount) filter (where p.method = 'card') as card,
               sum(p.amount) filter (where p.method = 'ewallet') as ewallet
        from sale_payments p where p.sale_id in (select id from s) group by p.sale_id
      )
      select l.code || ' - ' || l.name_ar as branch_ar, l.code || ' - ' || l.name_en as branch_en, s.currency,
             count(*) filter (where s.kind = 'sale')::int as receipts,
             coalesce(sum(s.total) filter (where s.kind = 'sale'), 0) as sales,
             coalesce(sum(s.total) filter (where s.kind <> 'sale'), 0) as returns,
             coalesce(sum(s.discount_total), 0) as discounts,
             coalesce(sum(s.total), 0) as net,
             case when count(*) filter (where s.kind = 'sale') > 0
                  then round(sum(s.total) filter (where s.kind = 'sale') / count(*) filter (where s.kind = 'sale'), 2) else 0 end as avg_basket,
             coalesce(sum(pay.cash), 0) as cash, coalesce(sum(pay.card), 0) as card, coalesce(sum(pay.ewallet), 0) as ewallet
      from s join locations l on l.id = s.location_id left join pay on pay.sale_id = s.id
      group by l.id, l.code, l.name_ar, l.name_en, s.currency
      order by s.currency, net desc
      limit ${limit}`,
  },

  sales_by_product: {
    titleEn: 'Sales by product',
    titleAr: 'المبيعات حسب المنتج',
    dated: true,
    columns: [
      col('code', 'Style', 'الموديل'),
      col('product', 'Product', 'المنتج'),
      col('currency', 'Currency', 'العملة'),
      col('qty', 'Units (net)', 'الكمية (صافي)', 'number', true),
      col('discounts', 'Discounts', 'الخصومات', 'money', true),
      col('net', 'Net sales', 'صافي المبيعات', 'money', true),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      select p.code, p.name_ar as product_ar, p.name_en as product_en, s.currency,
             sum(sl.qty)::int as qty, coalesce(sum(sl.discount_amount), 0) as discounts, coalesce(sum(sl.line_total), 0) as net
      from sale_lines sl
      join sales s on s.id = sl.sale_id
      join locations l on l.id = s.location_id
      join product_variants v on v.id = sl.variant_id
      join products p on p.id = v.product_id
      where ${localDay('s.occurred_at', 'l.timezone')} between ${from}::date and ${to}::date ${inLocs(sql`s.location_id`, locs)}
      group by p.id, p.code, p.name_ar, p.name_en, s.currency
      order by s.currency, net desc
      limit ${limit}`,
  },

  sales_by_cashier: {
    titleEn: 'Sales by cashier',
    titleAr: 'المبيعات حسب الكاشير',
    dated: true,
    columns: [
      col('cashier', 'Cashier', 'الكاشير'),
      col('branch', 'Branch', 'الفرع'),
      col('currency', 'Currency', 'العملة'),
      col('receipts', 'Receipts', 'عدد الفواتير', 'number', true),
      col('returnsCount', 'Returns / exchanges', 'مرتجع / استبدال', 'number', true),
      col('discounts', 'Discounts', 'الخصومات', 'money', true),
      col('net', 'Net sales', 'صافي المبيعات', 'money', true),
      col('shiftVariance', 'Shift cash variance', 'فرق نقدية الورديات', 'money', true),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      with s as (
        select s.* from sales s join locations l on l.id = s.location_id
        where ${localDay('s.occurred_at', 'l.timezone')} between ${from}::date and ${to}::date ${inLocs(sql`s.location_id`, locs)}
      ), v as (
        select sh.closed_by as cashier_id, sh.location_id, sum(sh.variance) as variance
        from shifts sh join locations l on l.id = sh.location_id
        where sh.status = 'closed' and ${localDay('sh.closed_at', 'l.timezone')} between ${from}::date and ${to}::date ${inLocs(sql`sh.location_id`, locs)}
        group by sh.closed_by, sh.location_id
      )
      select u.full_name as cashier, l.code as branch, s.currency,
             count(*) filter (where s.kind = 'sale')::int as receipts,
             count(*) filter (where s.kind <> 'sale')::int as returns_count,
             coalesce(sum(s.discount_total), 0) as discounts,
             coalesce(sum(s.total), 0) as net,
             coalesce(max(v.variance), 0) as shift_variance
      from s join users u on u.id = s.cashier_id join locations l on l.id = s.location_id
      left join v on v.cashier_id = s.cashier_id and v.location_id = s.location_id
      group by u.id, u.full_name, l.id, l.code, s.currency
      order by s.currency, net desc
      limit ${limit}`,
  },

  stock_on_hand: {
    titleEn: 'Stock on hand',
    titleAr: 'أرصدة المخزون',
    dated: false,
    columns: [
      col('location', 'Location', 'الموقع'),
      col('sku', 'SKU', 'الكود'),
      col('product', 'Product', 'المنتج'),
      col('size', 'Size', 'المقاس'),
      col('colour', 'Colour', 'اللون'),
      col('onHand', 'On hand', 'الرصيد', 'number'),
      col('reserved', 'Reserved', 'محجوز', 'number'),
      col('available', 'Available', 'المتاح', 'number'),
    ],
    query: ({ locs, limit }) => sql<Row>`
      select l.code as location, v.sku, p.name_ar as product_ar, p.name_en as product_en, sz.code as size,
             c.name_ar as colour_ar, c.name_en as colour_en, sl.on_hand, sl.reserved, sl.on_hand - sl.reserved as available
      from stock_levels sl
      join locations l on l.id = sl.location_id
      join product_variants v on v.id = sl.variant_id
      join products p on p.id = v.product_id
      join sizes sz on sz.id = v.size_id
      join colours c on c.id = v.colour_id
      where (sl.on_hand <> 0 or sl.reserved <> 0) ${inLocs(sql`sl.location_id`, locs)}
      order by l.code, v.sku
      limit ${limit}`,
  },

  stock_movements: {
    titleEn: 'Stock movements',
    titleAr: 'حركات المخزون',
    dated: true,
    columns: [
      col('time', 'Time', 'الوقت', 'datetime'),
      col('location', 'Location', 'الموقع'),
      col('sku', 'SKU', 'الكود'),
      col('reason', 'Reason', 'السبب'),
      col('qty', 'Qty', 'الكمية', 'number'),
      col('bucket', 'Bucket', 'النوع'),
      col('user', 'By', 'بواسطة'),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      select to_char(m.created_at at time zone l.timezone, 'YYYY-MM-DD HH24:MI') as time, l.code as location, v.sku,
             m.reason, m.qty, m.bucket, u.full_name as user
      from stock_movements m
      join locations l on l.id = m.location_id
      join product_variants v on v.id = m.variant_id
      left join users u on u.id = m.user_id
      where ${localDay('m.created_at', 'l.timezone')} between ${from}::date and ${to}::date ${inLocs(sql`m.location_id`, locs)}
      order by m.created_at desc, m.id desc
      limit ${limit}`,
  },

  transfers: {
    titleEn: 'Transfers',
    titleAr: 'التحويلات',
    dated: true,
    columns: [
      col('number', 'Number', 'الرقم'),
      col('created', 'Requested', 'تاريخ الطلب', 'date'),
      col('source', 'From', 'من'),
      col('destination', 'To', 'إلى'),
      col('status', 'Status', 'الحالة'),
      col('requested', 'Requested qty', 'الكمية المطلوبة', 'number', true),
      col('dispatched', 'Dispatched', 'المشحون', 'number', true),
      col('received', 'Received', 'المستلم', 'number', true),
      col('discrepancy', 'Discrepancy', 'فروقات'),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      select t.number, to_char(t.created_at at time zone src.timezone, 'YYYY-MM-DD') as created, src.code as source, dst.code as destination,
             t.status, coalesce(sum(tl.qty_requested), 0)::int as requested, coalesce(sum(tl.qty_dispatched), 0)::int as dispatched,
             coalesce(sum(tl.qty_received), 0)::int as received, case when t.has_discrepancy then 'yes' else '' end as discrepancy
      from transfers t
      join locations src on src.id = t.source_location_id
      join locations dst on dst.id = t.destination_location_id
      left join transfer_lines tl on tl.transfer_id = t.id
      where ${localDay('t.created_at', 'src.timezone')} between ${from}::date and ${to}::date
        ${locs === 'all' ? sql`` : sql`and (t.source_location_id in (${sql.join(locs)}) or t.destination_location_id in (${sql.join(locs)}))`}
      group by t.tenant_id, t.id, src.code, src.timezone, dst.code
      order by t.created_at desc
      limit ${limit}`,
  },

  cashbox: {
    titleEn: 'Cashbox periods',
    titleAr: 'فترات الخزنة',
    dated: true,
    columns: [
      col('branch', 'Branch', 'الفرع'),
      col('number', 'Period', 'الفترة'),
      col('currency', 'Currency', 'العملة'),
      col('opened', 'Opened', 'الفتح', 'datetime'),
      col('closed', 'Closed', 'القفل', 'datetime'),
      col('opening', 'Opening balance', 'رصيد أول المدة', 'money'),
      col('inflows', 'Shift cash in', 'نقدية الورديات', 'money', true),
      col('expenses', 'Expenses', 'المصروفات', 'money', true),
      col('expected', 'Expected', 'المتوقع', 'money'),
      col('counted', 'Counted', 'الفعلي', 'money'),
      col('variance', 'Variance', 'العجز / الزيادة', 'money', true),
      col('remitted', 'Remitted', 'المورَّد', 'money', true),
      col('status', 'Status', 'الحالة'),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      select l.code as branch, p.number, p.currency,
             to_char(p.opened_at at time zone l.timezone, 'YYYY-MM-DD HH24:MI') as opened,
             to_char(p.closed_at at time zone l.timezone, 'YYYY-MM-DD HH24:MI') as closed,
             p.opening_balance as opening,
             coalesce((select sum(amount) from cashbox_movements m where m.period_id = p.id and m.kind = 'shift_close'), 0) as inflows,
             coalesce((select sum(amount) from cashbox_movements m where m.period_id = p.id and m.kind = 'expense'), 0) as expenses,
             coalesce(p.expected_cash, (select sum(amount) from cashbox_movements m where m.period_id = p.id), 0) as expected,
             p.counted_cash as counted, p.variance, p.remitted, p.status
      from cashbox_periods p join locations l on l.id = p.location_id
      where ${localDay('p.opened_at', 'l.timezone')} <= ${to}::date
        and (p.closed_at is null or ${localDay('p.closed_at', 'l.timezone')} >= ${from}::date) ${inLocs(sql`p.location_id`, locs)}
      order by l.code, p.opened_at
      limit ${limit}`,
  },

  expenses: {
    titleEn: 'Expenses',
    titleAr: 'المصروفات',
    dated: true,
    columns: [
      col('number', 'Number', 'الرقم'),
      col('date', 'Date', 'التاريخ', 'date'),
      col('branch', 'Branch', 'الفرع'),
      col('category', 'Category', 'البند'),
      col('description', 'Description', 'البيان'),
      col('currency', 'Currency', 'العملة'),
      col('amount', 'Amount', 'المبلغ', 'money'),
      col('status', 'Status', 'الحالة'),
      // Only money that actually left the cashbox is totalled (pending / returned / rejected are not spent).
      col('paid', 'Paid from cashbox', 'المدفوع من الخزينة', 'money', true),
    ],
    query: ({ from, to, locs, limit }) => sql<Row>`
      select e.number, to_char(e.spent_on, 'YYYY-MM-DD') as date, l.code as branch, c.name_ar as category_ar, c.name_en as category_en,
             e.description, e.currency, e.amount, e.status, case when e.status = 'paid' then e.amount end as paid
      from expenses e join locations l on l.id = e.location_id join expense_categories c on c.id = e.category_id
      where e.spent_on between ${from}::date and ${to}::date and e.status <> 'cancelled' ${inLocs(sql`e.location_id`, locs)}
      order by e.spent_on desc, e.number desc
      limit ${limit}`,
  },
};

const STATUS_AR: Record<string, string> = {
  open: 'مفتوحة',
  closed: 'مقفولة',
  paid: 'مدفوع',
  pending_approval: 'بانتظار الاعتماد',
  returned: 'معاد للتعديل',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
  draft: 'مسودة',
  approved: 'معتمد',
  in_transit: 'في الطريق',
  partially_received: 'استلام جزئي',
  received: 'مستلم',
  yes: 'نعم',
};

const REASON_AR: Record<string, string> = {
  opening: 'رصيد افتتاحي',
  sale: 'بيع',
  return: 'مرتجع',
  exchange: 'استبدال',
  adjustment: 'تسوية',
  purchase_receipt: 'استلام مشتريات',
  manufacture_receipt: 'إضافة تصنيع',
  transfer_out: 'تحويل صادر',
  transfer_in: 'تحويل وارد',
  count_adjustment: 'تسوية جرد',
  reservation_hold: 'حجز',
  reservation_release: 'فك حجز',
};

/**
 * Tabular reports (SRS 6.3) for the reports screen and the Excel/PDF exports.
 * Every query runs inside the caller's tenant transaction (RLS) and is
 * narrowed to the locations where the caller holds `reports.view`. Amounts are
 * never converted: rows carry their currency and totals are per currency.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
  ) {}

  static definition(key: ReportKey) {
    const d = DEFS[key];
    return { titleEn: d.titleEn, titleAr: d.titleAr, columns: d.columns, dated: d.dated };
  }

  /** Locations the report may include, narrowed to `locationId` when given. */
  scope(locationId?: string, perm: PermissionCode = 'reports.view'): 'all' | string[] {
    const scope = scopeOf(this.access, [perm]);
    if (!locationId) return scope;
    if (scope !== 'all' && !scope.includes(locationId)) {
      throw AppError.forbidden(ERROR_CODES.OUT_OF_SCOPE, `Permission ${perm} does not cover this location`, { permission: perm, locationId });
    }
    return [locationId];
  }

  async run(key: ReportKey, params: ReportParams, locale: 'ar' | 'en' = 'ar', perm: PermissionCode = 'reports.view'): Promise<ReportResult> {
    const def = DEFS[key];
    if (!def) throw AppError.notFound('Report');
    const locs = this.scope(params.locationId, perm);
    const base: ReportResult = {
      key,
      titleEn: def.titleEn,
      titleAr: def.titleAr,
      params,
      columns: def.columns,
      rows: [],
      totals: [],
      truncated: false,
    };
    if (locs !== 'all' && !locs.length) return base;
    const { rows } = await def.query({ from: params.from, to: params.to, locs, limit: REPORT_ROW_CAP + 1 }).execute(this.tenantDb.db());
    const truncated = rows.length > REPORT_ROW_CAP;
    const shaped = rows.slice(0, REPORT_ROW_CAP).map((r) => this.shape(def, r, locale));
    return { ...base, rows: shaped, totals: this.totals(def, shaped), truncated };
  }

  /** snake_case SQL row -> camelCase report row; picks the locale's name; normalises money to the currency's digits. */
  private shape(def: ReportDef, raw: Row, locale: 'ar' | 'en'): Row {
    const camel: Row = {};
    for (const [k, v] of Object.entries(raw)) camel[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
    const out: Row = {};
    const currency = typeof camel.currency === 'string' ? camel.currency : 'EGP';
    for (const c of def.columns) {
      let v = camel[c.key] ?? camel[`${c.key}${locale === 'ar' ? 'Ar' : 'En'}`] ?? null;
      if (c.type === 'money' && v !== null) v = fromMinor(toMinor(String(v), currency), currency);
      else if (c.type === 'number' && v !== null) v = Number(v);
      else if (locale === 'ar' && typeof v === 'string' && (c.key === 'status' || c.key === 'discrepancy')) v = STATUS_AR[v] ?? v;
      else if (locale === 'ar' && typeof v === 'string' && c.key === 'reason') v = REASON_AR[v] ?? v;
      out[c.key] = v;
    }
    if (!def.columns.some((c) => c.key === 'currency') && camel.currency) out.currency = camel.currency;
    return out;
  }

  private totals(def: ReportDef, rows: Row[]): ReportResult['totals'] {
    const summed = def.columns.filter((c) => c.total);
    if (!summed.length) return [];
    const byCurrency = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const cur = typeof r.currency === 'string' ? r.currency : '';
      const acc = byCurrency.get(cur) ?? {};
      for (const c of summed) {
        const v = r[c.key];
        if (v === null || v === undefined) continue;
        acc[c.key] = (acc[c.key] ?? 0) + (c.type === 'money' ? toMinor(String(v), cur || 'EGP') : Number(v));
      }
      byCurrency.set(cur, acc);
    }
    return [...byCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, acc]) => ({
        currency,
        values: Object.fromEntries(
          summed.map((c) => [c.key, c.type === 'money' ? fromMinor(acc[c.key] ?? 0, currency || 'EGP') : (acc[c.key] ?? 0)]),
        ),
      }));
  }
}
