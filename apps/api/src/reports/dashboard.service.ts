import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { fromMinor, toMinor, type DashboardBranchDto, type DashboardDto, type LocRef, type SalesFigure } from '@mbr/shared';
import { TenantDb } from '../database/tenant-db.service';
import { StockQueryService } from '../inventory/stock-query.service';
import { WorkflowService } from '../inventory/workflow.service';
import { scopeOf } from '../inventory/scope';
import { AccessService } from '../rbac/access.service';

const money = (v: unknown, c: string) => fromMinor(toMinor(String(v ?? '0'), c), c);

/**
 * Owner dashboard (SRS 6.3, FR-REP-01..05). "Today" is each branch's own
 * business day (its time zone), so a Riyadh branch's day ends an hour before
 * Cairo's. Everything is narrowed to the branches where the viewer holds
 * `reports.view`, and money is grouped per currency, never converted.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly stock: StockQueryService,
    private readonly workflow: WorkflowService,
  ) {}

  async get(now = new Date()): Promise<DashboardDto> {
    const scope = scopeOf(this.access, ['reports.view']);
    const db = this.tenantDb.db();
    let lq = db
      .selectFrom('locations')
      .select(['id', 'code', 'nameEn', 'nameAr', 'type', 'currency', 'timezone'])
      .where('type', '=', 'branch')
      .where('isActive', '=', true);
    if (scope !== 'all') lq = scope.length ? lq.where('id', 'in', scope) : lq.where(sql<boolean>`false`);
    const branches = await lq.orderBy('code').execute();
    const ids = branches.map((b) => b.id);
    const nowIso = now.toISOString();
    const inIds = ids.length ? sql`s.location_id in (${sql.join(ids)})` : sql`false`;

    // Per branch: net & receipts for each of the last 14 business days (day 0 = today).
    const { rows: daily } = await sql<{ locationId: string; currency: string; ago: number; net: string; receipts: number }>`
      select location_id, currency, ago, coalesce(sum(total), 0) as net, (count(*) filter (where kind = 'sale'))::int as receipts
      from (
        select s.location_id, s.currency, s.total, s.kind,
               ((${nowIso}::timestamptz at time zone l.timezone)::date - (s.occurred_at at time zone l.timezone)::date) as ago
        from sales s join locations l on l.id = s.location_id
        where ${inIds}
          and s.occurred_at >= ${nowIso}::timestamptz - interval '15 days'
          and s.occurred_at <= ${nowIso}::timestamptz
      ) x
      where ago between 0 and 13
      group by location_id, currency, ago`.execute(db);

    const fig = (locationId: string, ago: number): SalesFigure => {
      const r = daily.find((d) => d.locationId === locationId && Number(d.ago) === ago);
      return { net: String(r?.net ?? '0'), receipts: Number(r?.receipts ?? 0) };
    };

    const branchDtos: DashboardBranchDto[] = branches.map((b) => {
      const c = b.currency!;
      const f = (ago: number) => {
        const x = fig(b.id, ago);
        return { net: money(x.net, c), receipts: x.receipts };
      };
      const week = daily.filter((d) => d.locationId === b.id && Number(d.ago) < 7).reduce((s, d) => s + toMinor(String(d.net), c), 0);
      return { location: loc(b), currency: c, today: f(0), yesterday: f(1), lastWeek: f(7), week: fromMinor(week, c), rank: 0 };
    });
    // Rank within each currency by the last 7 days.
    const currencies = [...new Set(branchDtos.map((b) => b.currency))].sort();
    for (const c of currencies) {
      branchDtos
        .filter((b) => b.currency === c)
        .sort((a, b) => toMinor(b.week, c) - toMinor(a.week, c))
        .forEach((b, i) => (b.rank = i + 1));
    }
    branchDtos.sort((a, b) => a.currency.localeCompare(b.currency) || a.rank - b.rank);

    const sales = currencies.map((c) => {
      const mine = branches.filter((b) => b.currency === c).map((b) => b.id);
      const sum = (ago: number): SalesFigure => {
        let net = 0;
        let receipts = 0;
        for (const d of daily) {
          if (Number(d.ago) !== ago || !mine.includes(d.locationId)) continue;
          net += toMinor(String(d.net), c);
          receipts += Number(d.receipts);
        }
        return { net: fromMinor(net, c), receipts };
      };
      const trend = Array.from({ length: 14 }, (_, i) => 13 - i).map((ago) => ({ date: dayLabel(now, ago), net: sum(ago).net }));
      return { currency: c, today: sum(0), yesterday: sum(1), lastWeek: sum(7), trend };
    });

    // Top products, last 7 days, per currency.
    const { rows: top } = await sql<{ productId: string; code: string; nameEn: string; nameAr: string; currency: string; qty: number; net: string }>`
      with recent as materialized (
        select s.tenant_id, s.id, s.currency from sales s
        where ${inIds} and s.occurred_at >= ${nowIso}::timestamptz - interval '7 days' and s.occurred_at <= ${nowIso}::timestamptz
      ), per_product as (
        select v.product_id, r.currency, sum(sl.qty)::int as qty, sum(sl.line_total) as net
        from recent r
        join sale_lines sl on sl.tenant_id = r.tenant_id and sl.sale_id = r.id
        join product_variants v on v.tenant_id = sl.tenant_id and v.id = sl.variant_id
        group by v.product_id, r.currency
      )
      select * from (
        select p.id as product_id, p.code, p.name_en, p.name_ar, pp.currency, pp.qty, pp.net,
               row_number() over (partition by pp.currency order by pp.net desc) as rn
        from per_product pp join products p on p.id = pp.product_id
      ) x where rn <= 5 order by currency, net desc`.execute(db);

    const [low, slow] = await Promise.all([
      this.stock.lowStock({ page: 1, pageSize: 5 }, ['reports.view']),
      this.stock.slowMoving({ page: 1, pageSize: 5 }, ['reports.view']),
    ]);

    // Cashbox: shortages of the last 30 days, live balances, cash on its way to HQ / the bank.
    const pIds = ids.length ? sql`p.location_id in (${sql.join(ids)})` : sql`false`;
    const { rows: shortages } = await sql<{ locationId: string; currency: string; number: string; variance: string; closedAt: Date }>`
      select p.location_id, p.currency, p.number, p.variance, p.closed_at from cashbox_periods p
      where ${pIds} and p.status = 'closed' and p.variance < 0 and p.closed_at >= ${nowIso}::timestamptz - interval '30 days'
      order by p.closed_at desc limit 10`.execute(db);
    const { rows: balances } = await sql<{ locationId: string; currency: string; balance: string; openedAt: Date }>`
      select p.location_id, p.currency, coalesce(sum(m.amount), 0) as balance, p.opened_at
      from cashbox_periods p left join cashbox_movements m on m.period_id = p.id
      where ${pIds} and p.status = 'open' group by p.tenant_id, p.id`.execute(db);
    const rIds = ids.length ? sql`r.location_id in (${sql.join(ids)})` : sql`false`;
    const { rows: transit } = await sql<{ currency: string; amount: string; n: number }>`
      select r.currency, sum(r.amount) as amount, count(*)::int as n from remittances r
      where ${rIds} and r.status in ('pending_approval', 'returned', 'in_transit') group by r.currency order by r.currency`.execute(db);

    const aIds = ids.length ? sql`a.location_id in (${sql.join(ids)})` : sql`false`;
    const { rows: alerts } = await sql<{ type: string; n: number }>`
      select a.type, count(*)::int as n from pos_alerts a where ${aIds} and a.resolved_at is null group by a.type`.execute(db);

    const byId = new Map(branches.map((b) => [b.id, b]));
    return {
      generatedAt: nowIso,
      branchCount: branches.length,
      sales,
      branches: branchDtos,
      topProducts: top.map((t) => ({
        productId: t.productId,
        code: t.code,
        nameEn: t.nameEn,
        nameAr: t.nameAr,
        currency: t.currency,
        qty: Number(t.qty),
        net: money(t.net, t.currency),
      })),
      lowStock: {
        total: low.total,
        threshold: low.threshold,
        items: low.items.map((i) => ({
          location: i.location,
          sku: i.variant.sku,
          nameEn: i.variant.nameEn,
          nameAr: i.variant.nameAr,
          available: i.available,
        })),
      },
      slowMoving: {
        total: slow.total,
        days: slow.days,
        items: slow.items.map((i) => ({
          location: i.location,
          sku: i.variant.sku,
          nameEn: i.variant.nameEn,
          nameAr: i.variant.nameAr,
          onHand: i.onHand,
          lastSoldAt: i.lastSoldAt,
        })),
      },
      cashbox: {
        shortages: shortages.map((s) => ({
          location: loc(byId.get(s.locationId)!),
          currency: s.currency,
          periodNumber: s.number,
          variance: money(s.variance, s.currency),
          closedAt: new Date(s.closedAt).toISOString(),
        })),
        balances: branches.map((b) => {
          const x = balances.find((r) => r.locationId === b.id);
          return {
            location: loc(b),
            currency: b.currency!,
            balance: money(x?.balance ?? '0', b.currency!),
            openedAt: x ? new Date(x.openedAt).toISOString() : null,
          };
        }),
        inTransit: transit.map((t) => ({ currency: t.currency, amount: money(t.amount, t.currency), count: Number(t.n) })),
      },
      alerts: { open: alerts.reduce((s, a) => s + Number(a.n), 0), byType: Object.fromEntries(alerts.map((a) => [a.type, Number(a.n)])) },
      approvals: await this.workflow.inboxSummary(),
    };
  }
}

function loc(l: { id: string; code: string; nameEn: string; nameAr: string; type: 'branch' | 'warehouse' }): LocRef {
  return { id: l.id, code: l.code, nameEn: l.nameEn, nameAr: l.nameAr, type: l.type };
}

/** Calendar label for "n days ago" (UTC date of the dashboard instant; display only). */
function dayLabel(now: Date, ago: number): string {
  return new Date(now.getTime() - ago * 86_400_000).toISOString().slice(0, 10);
}
