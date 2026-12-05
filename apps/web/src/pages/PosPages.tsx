import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  buildReceipt,
  receiptToHtml,
  tenantSettingsSchema,
  type Paginated,
  type PosAlertDto,
  type PosDeviceDto,
  type ReceiptData,
  type SaleDto,
  type ShiftDto,
  type TenantSettings,
} from '@mbr/shared';
import { api } from '../api/client';
import { useLocations } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Badge, Button, Card, Empty, ErrorNote, Loading, Modal, PageHeader, Select } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';

/** Branch filter limited to the branches the viewer may monitor. */
function BranchFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t, name } = useI18n();
  const { can } = useAuth();
  const { data } = useLocations();
  const branches = (data?.items ?? []).filter((l) => l.type === 'branch' && can('pos.monitor', l.id));
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('pos.branch')} style={{ maxInlineSize: 280 }}>
      <option value="">{t('pos.allBranches')}</option>
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.code} · {name(b)}
        </option>
      ))}
    </Select>
  );
}

function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <Button className="btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ‹
      </Button>
      <span className="muted">
        {page} / {pages}
      </span>
      <Button className="btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        ›
      </Button>
    </div>
  );
}

function Variance({ value, currency }: { value: string | null; currency: string }) {
  const { money } = useI18n();
  if (value === null) return <span className="muted">—</span>;
  const n = Number(value);
  return <span className={n < 0 ? 'text-danger strong' : n > 0 ? 'text-warning strong' : 'text-success'}>{money(value, currency)}</span>;
}

// ------------------------------------------------------------------ shifts

export function ShiftsPage() {
  const { t, name, money, dateTime } = useI18n();
  const [page, setPage] = useState(1);
  const [locationId, setLocationId] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['shifts', page, locationId],
    queryFn: () => api.get<Paginated<ShiftDto>>(`/shifts?page=${page}&pageSize=20${locationId ? `&locationId=${locationId}` : ''}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title={t('pos.shiftsTitle')} subtitle={t('pos.shiftsSubtitle')} />
      <div className="toolbar">
        <BranchFilter
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setPage(1);
          }}
        />
      </div>
      <ErrorNote error={error} />
      <Card padded={false}>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('pos.openedAt')}</th>
                <th>{t('pos.branch')}</th>
                <th>{t('pos.cashier')}</th>
                <th>{t('pos.status')}</th>
                <th className="num">{t('pos.txns')}</th>
                <th className="num">{t('pos.net')}</th>
                <th className="num">{t('pos.expected')}</th>
                <th className="num">{t('pos.counted')}</th>
                <th className="num">{t('pos.variance')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id} className="clickable" onClick={() => setOpen(s.id)}>
                  <td className="nowrap">{dateTime(s.openedAt)}</td>
                  <td>
                    <strong>{s.location.code}</strong> <span className="muted">{name(s.location)}</span>
                    <div className="muted small">{s.device.code}</div>
                  </td>
                  <td>{s.openedBy.fullName}</td>
                  <td>{s.status === 'open' ? <Badge tone="accent">{t('pos.open')}</Badge> : <Badge tone="muted">{t('pos.closed')}</Badge>}</td>
                  <td className="num">{s.salesCount}</td>
                  <td className="num">{money(s.netSales, s.currency)}</td>
                  <td className="num">{s.expectedCash ? money(s.expectedCash, s.currency) : '—'}</td>
                  <td className="num">{s.countedCash ? money(s.countedCash, s.currency) : '—'}</td>
                  <td className="num">
                    <Variance value={s.variance} currency={s.currency} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {data && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      {open && <ShiftModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ShiftModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, money, dateTime, name } = useI18n();
  const [sale, setSale] = useState<string | null>(null);
  const shift = useQuery({ queryKey: ['shift', id], queryFn: () => api.get<ShiftDto>(`/shifts/${id}`) });
  const sales = useQuery({ queryKey: ['sales', 'shift', id], queryFn: () => api.get<Paginated<SaleDto>>(`/sales?shiftId=${id}&pageSize=100`) });
  const s = shift.data;
  return (
    <Modal title={s ? t('pos.shiftTitle', { till: s.device.code, date: dateTime(s.openedAt) }) : t('pos.shiftsTitle')} onClose={onClose} wide>
      {!s ? (
        <Loading />
      ) : (
        <>
          <div className="stats stats-3">
            <div className="stat card">
              <span className="stat-label">{t('pos.expected')}</span>
              <span className="stat-value">{s.expectedCash ? money(s.expectedCash, s.currency) : '—'}</span>
            </div>
            <div className="stat card">
              <span className="stat-label">{t('pos.counted')}</span>
              <span className="stat-value">{s.countedCash ? money(s.countedCash, s.currency) : '—'}</span>
            </div>
            <div className="stat card">
              <span className="stat-label">{t('pos.variance')}</span>
              <span className="stat-value">
                <Variance value={s.variance} currency={s.currency} />
              </span>
            </div>
          </div>
          <dl className="dl">
            <dt>{t('pos.branch')}</dt>
            <dd>
              {s.location.code} · {name(s.location)} · {s.device.code}
            </dd>
            <dt>{t('pos.cashier')}</dt>
            <dd>
              {s.openedBy.fullName}
              {s.closedBy && s.closedBy.id !== s.openedBy.id && ` → ${s.closedBy.fullName}`}
            </dd>
            <dt>{t('pos.openedAt')}</dt>
            <dd>{dateTime(s.openedAt)}</dd>
            <dt>{t('pos.closedAt')}</dt>
            <dd>{s.closedAt ? dateTime(s.closedAt) : '—'}</dd>
            <dt>{t('pos.float')}</dt>
            <dd>{money(s.openingFloat, s.currency)}</dd>
            <dt>
              {t('pos.cash')} / {t('pos.card')} / {t('pos.ewallet')}
            </dt>
            <dd>
              {money(s.byMethod.cash, s.currency)} · {money(s.byMethod.card, s.currency)} · {money(s.byMethod.ewallet, s.currency)}
            </dd>
            {s.closeNote && (
              <>
                <dt>{t('pos.note')}</dt>
                <dd>{s.closeNote}</dd>
              </>
            )}
          </dl>
          <h3 className="section-title">
            {t('pos.salesTitle')} ({s.salesCount})
          </h3>
          <SalesTable items={sales.data?.items ?? []} onOpen={setSale} compact />
        </>
      )}
      {sale && <SaleModal id={sale} onClose={() => setSale(null)} />}
    </Modal>
  );
}

// ------------------------------------------------------------------ sales

export function SalesPage() {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [locationId, setLocationId] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
  if (locationId) qs.set('locationId', locationId);
  if (kind) qs.set('kind', kind);
  if (search.trim()) qs.set('search', search.trim());
  const { data, isLoading, error } = useQuery({
    queryKey: ['sales', qs.toString()],
    queryFn: () => api.get<Paginated<SaleDto>>(`/sales?${qs.toString()}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title={t('pos.salesTitle')} subtitle={t('pos.salesSubtitle')} />
      <div className="toolbar">
        <BranchFilter
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setPage(1);
          }}
        />
        <Select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPage(1);
          }}
          aria-label={t('pos.kind')}
          style={{ maxInlineSize: 180 }}
        >
          <option value="">{t('common.all')}</option>
          {(['sale', 'return', 'exchange'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`pos.kind.${k}`)}
            </option>
          ))}
        </Select>
        <input
          className="input"
          dir="ltr"
          placeholder={t('pos.searchReceipt')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          style={{ maxInlineSize: 240 }}
        />
      </div>
      <ErrorNote error={error} />
      <Card padded={false}>{isLoading ? <Loading /> : !data?.items.length ? <Empty /> : <SalesTable items={data.items} onOpen={setOpen} />}</Card>
      {data && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      {open && <SaleModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

const KIND_TONE = { sale: 'neutral', return: 'warning', exchange: 'accent' } as const;

function SalesTable({ items, onOpen, compact }: { items: SaleDto[]; onOpen: (id: string) => void; compact?: boolean }) {
  const { t, money, dateTime } = useI18n();
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('pos.receipt')}</th>
          <th>{t('pos.when')}</th>
          {!compact && <th>{t('pos.branch')}</th>}
          {!compact && <th>{t('pos.cashier')}</th>}
          <th>{t('pos.kind')}</th>
          <th>{t('pos.customer')}</th>
          <th className="num">{t('pos.total')}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((s) => (
          <tr key={s.id} className="clickable" onClick={() => onOpen(s.id)}>
            <td>
              <code className="code">{s.receiptNo}</code>
            </td>
            <td className="nowrap">{dateTime(s.occurredAt)}</td>
            {!compact && <td>{s.location.code}</td>}
            {!compact && <td>{s.cashier.fullName}</td>}
            <td>
              <Badge tone={KIND_TONE[s.kind]}>{t(`pos.kind.${s.kind}`)}</Badge>
              {s.originalSale && <div className="muted small">← {s.originalSale.receiptNo}</div>}
            </td>
            <td className="muted">{s.customer ? `${s.customer.name}` : '—'}</td>
            <td className="num strong">{money(s.total, s.currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SaleModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, money, dateTime, name, locale } = useI18n();
  const { data: s } = useQuery({ queryKey: ['sale', id], queryFn: () => api.get<SaleDto>(`/sales/${id}`) });
  const reprint = useMutation({
    mutationFn: async () => {
      const [receipt, settings] = await Promise.all([api.get<ReceiptData>(`/sales/${id}/receipt`), api.get<TenantSettings>('/settings')]);
      printHtml(receiptToHtml(buildReceipt(receipt, tenantSettingsSchema.parse(settings), locale)));
    },
  });
  return (
    <Modal
      title={s ? `${t('pos.receipt')} ${s.receiptNo}` : t('pos.receipt')}
      onClose={onClose}
      wide
      footer={
        <Button variant="primary" onClick={() => reprint.mutate()} disabled={!s || reprint.isPending}>
          {t('pos.reprint')}
        </Button>
      }
    >
      <ErrorNote error={reprint.error} />
      {!s ? (
        <Loading />
      ) : (
        <>
          <dl className="dl">
            <dt>{t('pos.kind')}</dt>
            <dd>
              <Badge tone={KIND_TONE[s.kind]}>{t(`pos.kind.${s.kind}`)}</Badge>
            </dd>
            <dt>{t('pos.when')}</dt>
            <dd>
              {dateTime(s.occurredAt)} <span className="muted small">({t('pos.syncedLate', { time: dateTime(s.syncedAt) })})</span>
            </dd>
            <dt>{t('pos.branch')}</dt>
            <dd>
              {s.location.code} · {name(s.location)}
            </dd>
            <dt>{t('pos.cashier')}</dt>
            <dd>{s.cashier.fullName}</dd>
            {s.customer && (
              <>
                <dt>{t('pos.customer')}</dt>
                <dd>
                  {s.customer.name} · <span dir="ltr">{s.customer.mobile}</span>
                </dd>
              </>
            )}
            {s.originalSale && (
              <>
                <dt>{t('pos.original')}</dt>
                <dd>
                  <code className="code">{s.originalSale.receiptNo}</code>
                </dd>
              </>
            )}
          </dl>
          <h3 className="section-title">{t('pos.items')}</h3>
          <table className="table">
            <tbody>
              {(s.lines ?? []).map((l) => (
                <tr key={l.id}>
                  <td>
                    <strong>{name({ nameEn: l.productNameEn, nameAr: l.productNameAr })}</strong>
                    <div className="muted small">
                      {l.size} · {name({ nameEn: l.colourEn, nameAr: l.colourAr })} · <code className="code">{l.sku}</code>
                    </div>
                  </td>
                  <td className="num">
                    {l.qty} × {money(l.unitPrice, s.currency)}
                  </td>
                  <td className="num muted">{l.discountPct > 0 ? `−${l.discountPct}%` : ''}</td>
                  <td className="num strong">{money(l.lineTotal, s.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totals-row">
            {Number(s.discountTotal) !== 0 && (
              <span className="muted">
                {money(s.subtotal, s.currency)} − {money(s.discountTotal, s.currency)}
              </span>
            )}
            <strong className="stat-value">{money(s.total, s.currency)}</strong>
          </div>
          <h3 className="section-title">{t('pos.payments')}</h3>
          <ul className="plain">
            {(s.payments ?? []).map((p, i) => (
              <li key={i}>
                {t(`pos.${p.method}`)} · {money(p.amount, s.currency)}
                {p.reference && <span className="muted"> · {p.reference}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

/** Browser print of a receipt (the back office has no USB printer). */
function printHtml(html: string) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const w = frame.contentWindow!;
  w.document.open();
  w.document.write(html);
  w.document.close();
  setTimeout(() => {
    w.focus();
    w.print();
    setTimeout(() => frame.remove(), 1000);
  }, 50);
}

// ------------------------------------------------------------------ tills

export function TillsPage() {
  const { t, name, dateTime } = useI18n();
  const qc = useQueryClient();
  const [locationId, setLocationId] = useState('');
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<TenantSettings>('/settings') });
  const devices = useQuery({
    queryKey: ['pos-devices', locationId],
    queryFn: () => api.get<PosDeviceDto[]>(`/pos/devices${locationId ? `?locationId=${locationId}` : ''}`),
    refetchInterval: 30_000,
  });
  const alerts = useQuery({
    queryKey: ['pos-alerts', locationId],
    queryFn: () => api.get<Paginated<PosAlertDto>>(`/pos/alerts?open=true&pageSize=50${locationId ? `&locationId=${locationId}` : ''}`),
  });
  const resolve = useMutation({
    mutationFn: (id: string) => api.post(`/pos/alerts/${id}/resolve`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['pos-alerts'] }),
  });
  const offline = settings.data?.offline;

  return (
    <>
      <PageHeader
        title={t('pos.tillsTitle')}
        subtitle={offline ? t('pos.tillsSubtitle', { alert: offline.alertAfterHours, lock: offline.lockAfterHours }) : undefined}
      />
      <div className="toolbar">
        <BranchFilter value={locationId} onChange={setLocationId} />
      </div>
      <ErrorNote error={devices.error} />
      <Card padded={false}>
        {devices.isLoading ? (
          <Loading />
        ) : !devices.data?.length ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('pos.till')}</th>
                <th>{t('pos.branch')}</th>
                <th>{t('pos.health')}</th>
                <th>{t('pos.lastSync')}</th>
                <th className="num">{t('pos.pending')}</th>
                <th>{t('pos.status')}</th>
                <th>{t('pos.version')}</th>
              </tr>
            </thead>
            <tbody>
              {devices.data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <code className="code">{d.code}</code>
                    <div className="muted small">{d.name}</div>
                  </td>
                  <td>
                    {d.location.code} <span className="muted">{name(d.location)}</span>
                  </td>
                  <td>
                    <span className={`health health-${d.offline.level}`}>{t(`pos.level.${d.offline.level}` as MessageKey)}</span>
                  </td>
                  <td className="nowrap">
                    {d.lastSyncAt ? dateTime(d.lastSyncAt) : t('pos.never')}
                    {d.offline.level !== 'ok' && <div className="muted small">{t('pos.hoursAgo', { n: Math.floor(d.offline.hoursSinceSync) })}</div>}
                  </td>
                  <td className="num">
                    {d.pendingCount > 0 ? <strong className={d.offline.level === 'ok' ? '' : 'text-danger'}>{d.pendingCount}</strong> : '0'}
                    {d.oldestPendingAt && <div className="muted small">{dateTime(d.oldestPendingAt)}</div>}
                  </td>
                  <td>{d.openShiftId ? <Badge tone="accent">{t('pos.openShift')}</Badge> : <span className="muted">—</span>}</td>
                  <td className="muted small">{d.appVersion ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <h3 className="section-title">{t('pos.alerts')}</h3>
      <Card padded={false}>
        {alerts.isLoading ? (
          <Loading />
        ) : !alerts.data?.items.length ? (
          <Empty>{t('pos.noAlerts')}</Empty>
        ) : (
          <table className="table">
            <tbody>
              {alerts.data.items.map((a) => (
                <tr key={a.id}>
                  <td className="nowrap">{dateTime(a.createdAt)}</td>
                  <td>{a.location.code}</td>
                  <td>
                    <Badge
                      tone={
                        a.type === 'shift_variance' ||
                        a.type === 'negative_stock' ||
                        a.type.endsWith('_discrepancy') ||
                        a.type === 'reserved_stock_sold'
                          ? 'warning'
                          : 'neutral'
                      }
                    >
                      {t(`pos.alert.${a.type}` as MessageKey)}
                    </Badge>
                  </td>
                  <td className="muted small">{describeAlert(a)}</td>
                  <td className="num">
                    <Button className="btn-sm" onClick={() => resolve.mutate(a.id)} disabled={resolve.isPending}>
                      {t('pos.resolve')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

export function describeAlert(a: PosAlertDto): string {
  const d = a.details as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof d.receiptNo === 'string') parts.push(d.receiptNo);
  if (typeof d.number === 'string') parts.push(d.number);
  if (typeof d.receiptNumber === 'string') parts.push(d.receiptNumber);
  if (Array.isArray(d.lines)) {
    const diff = (d.lines as { difference?: number }[]).reduce((n, l) => n + (l.difference ?? 0), 0);
    parts.push(`${d.lines.length} × SKU, ${diff > 0 ? '+' : ''}${diff}`);
  }
  if (Array.isArray(d.variants))
    parts.push(
      (d.variants as { sku?: string }[])
        .map((v) => v.sku)
        .filter(Boolean)
        .join(', '),
    );
  if (typeof d.variance === 'string') parts.push(`${d.variance} ${String(d.currency ?? '')}`);
  if (Array.isArray(d.violations)) parts.push(d.violations.join(', '));
  if (Array.isArray(d.permissions)) parts.push(d.permissions.join(', '));
  if (typeof d.hoursOffline === 'number') parts.push(`${d.hoursOffline} h`);
  return parts.join(' · ');
}
