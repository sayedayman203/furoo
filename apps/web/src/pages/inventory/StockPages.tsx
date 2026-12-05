import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { LowStockRowDto, MovementDto, Paginated, PosAlertDto, SlowMovingRowDto, StockRowDto } from '@mbr/shared';
import { api } from '../../api/client';
import { Button, Card, Empty, ErrorNote, Loading, PageHeader } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { describeAlert } from '../PosPages';
import { ItemCell, LocCell, LocationSelect, Pager, SearchBox, Signed, Stat, Tabs } from './common';

interface LocationSummary {
  location: StockRowDto['location'];
  onHand: number;
  reserved: number;
  available: number;
  inTransitIn: number;
  inTransitOut: number;
  variants: number;
  lowStock: number;
}

export const INVENTORY_ALERT_TYPES = ['negative_stock', 'reserved_stock_sold', 'transfer_discrepancy', 'receipt_discrepancy', 'reservation_expired'];

export function StockPage() {
  const { t, number } = useI18n();
  const [tab, setTab] = useState<'levels' | 'movements'>('levels');
  const [locationId, setLocationId] = useState('');
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [page, setPage] = useState(1);
  const summary = useQuery({ queryKey: ['stock-summary'], queryFn: () => api.get<LocationSummary[]>('/stock/summary') });
  const rows = summary.data ?? [];
  const shown = locationId ? rows.filter((r) => r.location.id === locationId) : rows;
  const sum = (k: keyof Omit<LocationSummary, 'location'>) => shown.reduce((a, r) => a + r[k], 0);

  const qs = `page=${page}&pageSize=25${locationId ? `&locationId=${locationId}` : ''}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`;
  const levels = useQuery({
    queryKey: ['stock', qs, lowOnly],
    enabled: tab === 'levels',
    queryFn: () => api.get<Paginated<StockRowDto>>(`/stock?${qs}${lowOnly ? '&onlyAvailableBelow=3' : ''}`),
    placeholderData: keepPreviousData,
  });
  const moves = useQuery({
    queryKey: ['movements', page, locationId],
    enabled: tab === 'movements',
    queryFn: () => api.get<Paginated<MovementDto>>(`/stock/movements?page=${page}&pageSize=25${locationId ? `&locationId=${locationId}` : ''}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title={t('inv.stock.title')}
        subtitle={t('inv.stock.subtitle')}
        actions={
          <Link className="btn btn-secondary" to="/labels">
            {t('inv.stock.printLabels')}
          </Link>
        }
      />
      <div className="stats">
        <Stat label={t('inv.stock.totalOnHand')} value={number(sum('onHand'))} />
        <Stat label={t('inv.stock.totalReserved')} value={number(sum('reserved'))} />
        <Stat label={t('inv.stock.totalTransit')} value={number(sum('inTransitIn'))} />
        <Stat label={t('inv.stock.totalLow')} value={number(sum('lowStock'))} tone={sum('lowStock') ? 'warning' : undefined} />
      </div>

      <InventoryAlerts locationId={locationId} />

      {rows.length > 1 && !locationId && (
        <>
          <h3 className="section-title">{t('inv.stock.byLocation')}</h3>
          <Card padded={false} className="table-scroll">
            <table className="table table-hover table-compact">
              <thead>
                <tr>
                  <th>{t('inv.location')}</th>
                  <th className="num">{t('inv.stock.variants')}</th>
                  <th className="num">{t('inv.onHand')}</th>
                  <th className="num">{t('inv.reserved')}</th>
                  <th className="num">{t('inv.available')}</th>
                  <th className="num">{t('inv.inTransitIn')}</th>
                  <th className="num">{t('inv.inTransitOut')}</th>
                  <th className="num">{t('inv.stock.low')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.location.id} className="clickable" onClick={() => setLocationId(r.location.id)}>
                    <td>
                      <LocCell loc={r.location} />{' '}
                      <span className="muted small">{r.location.type === 'warehouse' ? t('inv.warehouse') : t('inv.branch')}</span>
                    </td>
                    <td className="num">{number(r.variants)}</td>
                    <td className="num strong">{number(r.onHand)}</td>
                    <td className="num">{r.reserved ? number(r.reserved) : '—'}</td>
                    <td className="num">{number(r.available)}</td>
                    <td className="num">{r.inTransitIn ? number(r.inTransitIn) : '—'}</td>
                    <td className="num">{r.inTransitOut ? number(r.inTransitOut) : '—'}</td>
                    <td className={`num ${r.lowStock ? 'text-warning strong' : ''}`}>{r.lowStock || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      <Tabs
        value={tab}
        onChange={(v) => {
          setTab(v);
          setPage(1);
        }}
        tabs={[
          { id: 'levels', label: t('inv.stock.levels') },
          { id: 'movements', label: t('inv.stock.movements') },
        ]}
      />
      <div className="toolbar">
        <LocationSelect
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setPage(1);
          }}
        />
        {tab === 'levels' && (
          <>
            <SearchBox
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
              placeholder={t('inv.searchItems')}
            />
            <label className="check">
              <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />
              <span>{t('inv.stock.lowOnly')}</span>
            </label>
          </>
        )}
      </div>
      {tab === 'levels' ? (
        <>
          <ErrorNote error={levels.error} />
          <Card padded={false}>
            {levels.isLoading ? (
              <Loading />
            ) : !levels.data?.items.length ? (
              <Empty />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('inv.item')}</th>
                    <th>{t('inv.location')}</th>
                    <th className="num">{t('inv.onHand')}</th>
                    <th className="num">{t('inv.reserved')}</th>
                    <th className="num">{t('inv.available')}</th>
                    <th className="num">{t('inv.inTransitIn')}</th>
                  </tr>
                </thead>
                <tbody>
                  {levels.data.items.map((r) => (
                    <tr key={`${r.location.id}:${r.variant.id}`}>
                      <td>
                        <ItemCell v={r.variant} />
                      </td>
                      <td>
                        <LocCell loc={r.location} />
                      </td>
                      <td className={`num ${r.onHand < 0 ? 'text-danger strong' : ''}`}>{number(r.onHand)}</td>
                      <td className="num">{r.reserved ? <span className="text-warning strong">{number(r.reserved)}</span> : '—'}</td>
                      <td className={`num strong ${r.available <= 2 ? 'text-warning' : ''}`}>{number(r.available)}</td>
                      <td className="num">{r.inTransitIn ? number(r.inTransitIn) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {levels.data && <Pager page={page} total={levels.data.total} pageSize={levels.data.pageSize} onPage={setPage} />}
        </>
      ) : (
        <>
          <ErrorNote error={moves.error} />
          <Card padded={false}>
            {moves.isLoading ? (
              <Loading />
            ) : !moves.data?.items.length ? (
              <Empty />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('inv.date')}</th>
                    <th>{t('inv.item')}</th>
                    <th>{t('inv.location')}</th>
                    <th>{t('inv.reasonCol')}</th>
                    <th className="num">{t('inv.qty')}</th>
                    <th>{t('inv.by')}</th>
                  </tr>
                </thead>
                <tbody>
                  {moves.data.items.map((m) => (
                    <MovementRow key={m.id} m={m} />
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {moves.data && <Pager page={page} total={moves.data.total} pageSize={moves.data.pageSize} onPage={setPage} />}
        </>
      )}
    </>
  );
}

function MovementRow({ m }: { m: MovementDto }) {
  const { t, dateTime } = useI18n();
  return (
    <tr>
      <td className="nowrap muted small">{dateTime(m.createdAt)}</td>
      <td>
        <ItemCell v={m.variant} />
      </td>
      <td>
        <LocCell loc={m.location} />
      </td>
      <td>
        {t(`inv.reason.${m.reason}` as MessageKey)}
        {m.bucket === 'reserved' && <div className="muted small">{t('inv.stock.bucket.reserved')}</div>}
      </td>
      <td className={`num strong ${m.qty < 0 ? 'text-danger' : 'text-success'}`}>
        <Signed n={m.qty} />
      </td>
      <td className="muted">{m.user?.fullName ?? '—'}</td>
    </tr>
  );
}

/** Open inventory alerts visible to the viewer (warehouse keepers included). */
export function InventoryAlerts({ locationId }: { locationId?: string }) {
  const { t, dateTime } = useI18n();
  const qc = useQueryClient();
  const alerts = useQuery({
    queryKey: ['pos-alerts', 'inventory', locationId ?? ''],
    queryFn: () => api.get<Paginated<PosAlertDto>>(`/pos/alerts?open=true&pageSize=50${locationId ? `&locationId=${locationId}` : ''}`),
    retry: false,
  });
  const resolve = useMutation({
    mutationFn: (id: string) => api.post(`/pos/alerts/${id}/resolve`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['pos-alerts'] }),
  });
  const items = (alerts.data?.items ?? []).filter((a) => INVENTORY_ALERT_TYPES.includes(a.type)).slice(0, 6);
  if (!items.length) return null;
  return (
    <>
      <h3 className="section-title">{t('inv.alerts.title')}</h3>
      <Card padded={false} className="alert-list">
        <table className="table table-compact">
          <tbody>
            {items.map((a) => (
              <tr key={a.id}>
                <td className="nowrap muted small">{dateTime(a.createdAt)}</td>
                <td>
                  <strong className="text-warning">{t(`pos.alert.${a.type}` as MessageKey)}</strong>
                </td>
                <td>{a.location.code}</td>
                <td className="muted small">{describeAlert(a)}</td>
                <td className="cell-actions">
                  <Button className="btn-sm" onClick={() => resolve.mutate(a.id)} disabled={resolve.isPending}>
                    {t('pos.resolve')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

export function StockReportsPage() {
  const { t, number, dateTime } = useI18n();
  const [tab, setTab] = useState<'low' | 'slow'>('low');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const qs = `page=${page}&pageSize=25${locationId ? `&locationId=${locationId}` : ''}`;
  const low = useQuery({
    queryKey: ['low-stock', qs],
    enabled: tab === 'low',
    queryFn: () => api.get<Paginated<LowStockRowDto> & { threshold: number }>(`/reports/low-stock?${qs}`),
    placeholderData: keepPreviousData,
  });
  const slow = useQuery({
    queryKey: ['slow-moving', qs],
    enabled: tab === 'slow',
    queryFn: () => api.get<Paginated<SlowMovingRowDto> & { days: number }>(`/reports/slow-moving?${qs}`),
    placeholderData: keepPreviousData,
  });
  const data = tab === 'low' ? low : slow;
  return (
    <>
      <PageHeader title={t('inv.rep.title')} subtitle={t('inv.rep.subtitle')} />
      <Tabs
        value={tab}
        onChange={(v) => {
          setTab(v);
          setPage(1);
        }}
        tabs={[
          { id: 'low', label: t('inv.rep.low'), count: low.data?.total },
          { id: 'slow', label: t('inv.rep.slow'), count: slow.data?.total },
        ]}
      />
      <div className="toolbar">
        <LocationSelect
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setPage(1);
          }}
        />
        <span className="muted small toolbar-note">
          {tab === 'low' ? low.data && t('inv.rep.lowHint', { n: low.data.threshold }) : slow.data && t('inv.rep.slowHint', { n: slow.data.days })}
        </span>
      </div>
      <ErrorNote error={data.error} />
      <Card padded={false}>
        {data.isLoading ? (
          <Loading />
        ) : !data.data?.items.length ? (
          <Empty />
        ) : tab === 'low' ? (
          <table className="table">
            <thead>
              <tr>
                <th>{t('inv.item')}</th>
                <th>{t('inv.location')}</th>
                <th className="num">{t('inv.onHand')}</th>
                <th className="num">{t('inv.reserved')}</th>
                <th className="num">{t('inv.available')}</th>
              </tr>
            </thead>
            <tbody>
              {low.data!.items.map((r) => (
                <tr key={`${r.location.id}:${r.variant.id}`}>
                  <td>
                    <ItemCell v={r.variant} />
                  </td>
                  <td>
                    <LocCell loc={r.location} />
                  </td>
                  <td className="num">{number(r.onHand)}</td>
                  <td className="num">{r.reserved || '—'}</td>
                  <td className={`num strong ${r.available <= 0 ? 'text-danger' : 'text-warning'}`}>{number(r.available)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('inv.item')}</th>
                <th>{t('inv.location')}</th>
                <th className="num">{t('inv.onHand')}</th>
                <th>{t('inv.rep.lastSold')}</th>
                <th className="num">{t('inv.rep.days')}</th>
              </tr>
            </thead>
            <tbody>
              {slow.data!.items.map((r) => (
                <tr key={`${r.location.id}:${r.variant.id}`}>
                  <td>
                    <ItemCell v={r.variant} />
                  </td>
                  <td>
                    <LocCell loc={r.location} />
                  </td>
                  <td className="num strong">{number(r.onHand)}</td>
                  <td className="muted small">{r.lastSoldAt ? dateTime(r.lastSoldAt) : t('inv.rep.never')}</td>
                  <td className="num">{r.daysSinceSale ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {data.data && <Pager page={page} total={data.data.total} pageSize={data.data.pageSize} onPage={setPage} />}
    </>
  );
}
