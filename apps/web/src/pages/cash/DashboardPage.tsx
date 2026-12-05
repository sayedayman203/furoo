import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { DashboardDto, DashboardSalesDto } from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { LocCell } from '../inventory/common';

/** Percentage change, or null when the base is zero. */
function change(now: string, base: string): number | null {
  const b = Number(base);
  if (!b) return null;
  return Math.round(((Number(now) - b) / b) * 100);
}

function Delta({ now, base, label }: { now: string; base: string; label: string }) {
  const pct = change(now, base);
  return (
    <div className="delta-row">
      <span className={`delta ${pct === null ? '' : pct >= 0 ? 'delta-up' : 'delta-down'}`}>
        <bdi dir="ltr">{pct === null ? '—' : `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}%`}</bdi>
      </span>
      <span className="muted small">{label}</span>
    </div>
  );
}

/** 14-day bar chart; today's bar is highlighted. Pure SVG, no chart library. */
function Trend({ s }: { s: DashboardSalesDto }) {
  const { money, dir } = useI18n();
  const max = Math.max(1, ...s.trend.map((d) => Number(d.net)));
  const w = 14;
  const gap = 4;
  const h = 64;
  const bars = dir === 'rtl' ? [...s.trend].reverse() : s.trend;
  return (
    <svg className="trend" viewBox={`0 0 ${bars.length * (w + gap)} ${h}`} role="img" aria-label="trend" preserveAspectRatio="none">
      {bars.map((d, i) => {
        const bh = Math.max(2, (Number(d.net) / max) * (h - 4));
        const last = d.date === s.trend[s.trend.length - 1]!.date;
        return (
          <rect key={d.date} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={3} className={last ? 'bar bar-today' : 'bar'}>
            <title>{`${d.date}: ${money(d.net, s.currency)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

export function DashboardPage() {
  const { me } = useAuth();
  const { t, money, number, name, dateTime } = useI18n();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardDto>('/dashboard'), refetchInterval: 60_000 });
  if (!me) return null;
  const d = q.data;
  const first = me.user.fullName.split(' ')[0] ?? me.user.fullName;
  const currencies = d ? [...new Set(d.branches.map((b) => b.currency))] : [];

  return (
    <>
      <PageHeader
        title={t('dash.title', { name: first })}
        subtitle={t('dash.subtitle')}
        actions={d && <span className="muted small">{t('dash.updated', { time: dateTime(d.generatedAt) })}</span>}
      />
      <ErrorNote error={q.error} />
      {q.isLoading || !d ? (
        <Loading />
      ) : (
        <>
          {/* Sales today, one card per currency, side by side. */}
          <div className="dash-kpis">
            {d.sales.map((s) => (
              <Card key={s.currency} className="kpi">
                <div className="kpi-head">
                  <span className="stat-label">{t('dash.today')}</span>
                  <Badge tone="accent">{s.currency}</Badge>
                </div>
                <strong className="kpi-value">{money(s.today.net, s.currency)}</strong>
                <span className="muted small">{t('dash.receipts', { n: number(s.today.receipts) })}</span>
                <Delta now={s.today.net} base={s.yesterday.net} label={`${t('dash.vsYesterday')} (${money(s.yesterday.net, s.currency)})`} />
                <Delta now={s.today.net} base={s.lastWeek.net} label={`${t('dash.vsLastWeek')} (${money(s.lastWeek.net, s.currency)})`} />
                <div className="kpi-trend">
                  <span className="muted small">{t('dash.trend')}</span>
                  <Trend s={s} />
                </div>
              </Card>
            ))}
            <Card className="kpi kpi-side">
              <Link to="/transfers" className="kpi-tile">
                <span className="stat-label">{t('dash.approvals')}</span>
                <strong className="kpi-value">{number(d.approvals.pending)}</strong>
                <span className="muted small">
                  {Object.entries(d.approvals.byProcess)
                    .filter(([, n]) => n > 0)
                    .map(([p, n]) => `${t(`inv.approval.process.${p}` as MessageKey)} ${n}`)
                    .join(' · ') || '—'}
                </span>
              </Link>
              <Link to="/tills" className="kpi-tile">
                <span className="stat-label">{t('dash.alerts')}</span>
                <strong className={`kpi-value ${d.alerts.open ? 'text-danger' : ''}`}>{number(d.alerts.open)}</strong>
                <span className="muted small">
                  {Object.entries(d.alerts.byType)
                    .slice(0, 3)
                    .map(([type, n]) => `${t(`pos.alert.${type}` as MessageKey)} ${n}`)
                    .join(' · ') || '—'}
                </span>
              </Link>
            </Card>
          </div>

          <div className="dash-grid">
            {/* Branch ranking per currency: never mixed. */}
            <Card padded={false} className="dash-ranking">
              <h3 className="card-title card-title-padded">{t('dash.ranking')}</h3>
              <table className="table table-compact">
                <thead>
                  <tr>
                    <th>{t('dash.rank')}</th>
                    <th>{t('dash.branch')}</th>
                    <th className="num">{t('dash.today')}</th>
                    <th className="num">{t('dash.yesterday')}</th>
                    <th className="num">{t('dash.week')}</th>
                  </tr>
                </thead>
                {currencies.map((cur) => (
                  <tbody key={cur}>
                    <tr className="group-row">
                      <td colSpan={5}>
                        <Badge tone="accent">{cur}</Badge>
                      </td>
                    </tr>
                    {d.branches
                      .filter((b) => b.currency === cur && Number(b.week) > 0)
                      .map((b) => {
                        const pct = change(b.today.net, b.yesterday.net);
                        return (
                          <tr key={b.location.id}>
                            <td className="muted">{b.rank}</td>
                            <td>
                              <LocCell loc={b.location} />
                            </td>
                            <td className="num">
                              {money(b.today.net, cur)}
                              {pct !== null && (
                                <div className={`small ${pct >= 0 ? 'text-success' : 'text-danger'}`}>
                                  <bdi dir="ltr">{`${pct >= 0 ? '+' : '−'}${Math.abs(pct)}%`}</bdi>
                                </div>
                              )}
                            </td>
                            <td className="num muted">{money(b.yesterday.net, cur)}</td>
                            <td className="num strong">{money(b.week, cur)}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                ))}
              </table>
            </Card>

            <Card className="dash-cash">
              <h3 className="card-title">{t('dash.cash')}</h3>
              <div className="cash-sums">
                {[...new Set(d.cashbox.balances.map((b) => b.currency))].map((cur) => (
                  <div key={cur} className="cash-sum">
                    <span className="muted small">
                      {t('dash.inBoxes')} · {cur}
                    </span>
                    <strong>
                      {money(
                        d.cashbox.balances.filter((b) => b.currency === cur).reduce((a, b) => a + Number(b.balance), 0),
                        cur,
                      )}
                    </strong>
                  </div>
                ))}
                {d.cashbox.inTransit.map((x) => (
                  <div key={x.currency} className="cash-sum">
                    <span className="muted small">
                      {t('dash.inTransit')} · {x.currency}
                    </span>
                    <strong>{money(x.amount, x.currency)}</strong>
                    <span className="muted small">
                      {x.count} {t('cash.remittances')}
                    </span>
                  </div>
                ))}
              </div>
              <h4 className="subhead">{t('dash.shortages')}</h4>
              {!d.cashbox.shortages.length ? (
                <p className="muted small">{t('dash.noShortages')}</p>
              ) : (
                <ul className="dash-list">
                  {d.cashbox.shortages.map((s) => (
                    <li key={s.periodNumber}>
                      <LocCell loc={s.location} />
                      <span className="muted small code">{s.periodNumber}</span>
                      <strong className="text-danger">
                        <bdi dir="ltr">{money(s.variance, s.currency)}</bdi>
                      </strong>
                    </li>
                  ))}
                </ul>
              )}
              <Link to="/cashbox" className="link small">
                {t('dash.viewAll')}
              </Link>
            </Card>

            <Card className="dash-top">
              <h3 className="card-title">{t('dash.topProducts')}</h3>
              {!d.topProducts.length ? (
                <Empty>{t('dash.noSales')}</Empty>
              ) : (
                <ol className="dash-list dash-top-list">
                  {d.topProducts.map((p) => (
                    <li key={`${p.productId}-${p.currency}`}>
                      <div>
                        <strong>{name(p)}</strong>
                        <div className="muted small code">{p.code}</div>
                      </div>
                      <span className="muted small nowrap">
                        {number(p.qty)} {t('dash.qty')}
                      </span>
                      <strong className="nowrap">{money(p.net, p.currency)}</strong>
                    </li>
                  ))}
                </ol>
              )}
            </Card>

            <Card className="dash-stock">
              <h3 className="card-title">{t('dash.lowStock')}</h3>
              <p className="muted small">{t('dash.lowStockHint', { n: number(d.lowStock.total), threshold: d.lowStock.threshold })}</p>
              <ul className="dash-list">
                {d.lowStock.items.slice(0, 5).map((i) => (
                  <li key={`${i.location.id}-${i.sku}`}>
                    <div>
                      <strong>{name(i)}</strong>
                      <div className="muted small code">
                        {i.sku} · {i.location.code}
                      </div>
                    </div>
                    <Badge tone={i.available <= 0 ? 'warning' : 'neutral'}>{number(i.available)}</Badge>
                  </li>
                ))}
              </ul>
              <h3 className="card-title card-title-gap">{t('dash.slow')}</h3>
              <p className="muted small">{t('dash.slowHint', { n: number(d.slowMoving.total), days: d.slowMoving.days })}</p>
              <ul className="dash-list">
                {d.slowMoving.items.slice(0, 4).map((i) => (
                  <li key={`${i.location.id}-${i.sku}`}>
                    <div>
                      <strong>{name(i)}</strong>
                      <div className="muted small code">
                        {i.sku} · {i.location.code}
                      </div>
                    </div>
                    <span className="muted small nowrap">
                      {number(i.onHand)} {t('dash.qty')}
                    </span>
                  </li>
                ))}
              </ul>
              <Link to="/stock-reports" className="link small">
                {t('dash.viewAll')}
              </Link>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
