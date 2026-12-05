import { useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Paginated, StockCountDto } from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import { ApprovalTimeline, ItemCell, LocCell, LocationSelect, Pager, Signed, Stat, StatusBadge } from './common';
import { DecidePanel, useInvalidateInventory } from './TransferPages';

export function StockCountsPage() {
  const { t, dateTime, number } = useI18n();
  const { can } = useAuth();
  const nav = useNavigate();
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: ['stock-counts', page, locationId],
    queryFn: () => api.get<Paginated<StockCountDto>>(`/stock-counts?page=${page}&pageSize=20${locationId ? `&locationId=${locationId}` : ''}`),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title={t('inv.counts.title')}
        subtitle={t('inv.counts.subtitle')}
        actions={
          can('stock_counts.run') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('inv.counts.new')}
            </Button>
          )
        }
      />
      <div className="toolbar">
        <LocationSelect value={locationId} onChange={setLocationId} />
      </div>
      <ErrorNote error={list.error} />
      <Card padded={false}>
        {list.isLoading ? (
          <Loading />
        ) : !list.data?.items.length ? (
          <Empty />
        ) : (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>{t('inv.number')}</th>
                <th>{t('inv.location')}</th>
                <th>{t('inv.counts.scope')}</th>
                <th>{t('inv.status')}</th>
                <th className="num">{t('inv.counts.itemsCounted')}</th>
                <th className="num">{t('inv.counts.surplus')}</th>
                <th className="num">{t('inv.counts.shortage')}</th>
                <th>{t('inv.created')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => nav(`/stock-counts/${c.id}`)}>
                  <td className="code strong">{c.number}</td>
                  <td>
                    <LocCell loc={c.location} />
                  </td>
                  <td>{c.scope === 'full' ? t('inv.counts.full') : t('inv.counts.partial')}</td>
                  <td>
                    <StatusBadge status={c.status} />
                  </td>
                  <td className="num">{number(c.summary.counted)}</td>
                  <td className="num text-warning">
                    <Signed n={c.summary.surplus} zero="—" />
                  </td>
                  <td className="num text-danger">
                    <Signed n={-c.summary.shortage} zero="—" />
                  </td>
                  <td className="muted small nowrap">
                    {dateTime(c.createdAt)}
                    <div>{c.startedBy?.fullName}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {list.data && <Pager page={page} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
      {creating && <StartCount onClose={() => setCreating(false)} onCreated={(id) => nav(`/stock-counts/${id}`)} />}
    </>
  );
}

function StartCount({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidateInventory();
  const [locationId, setLocationId] = useState('');
  const [scope, setScope] = useState<'full' | 'partial'>('partial');
  const save = useMutation({
    mutationFn: () => api.post<StockCountDto>('/stock-counts', { locationId, scope }),
    onSuccess: (c) => {
      void invalidate();
      onCreated(c.id);
    },
  });
  return (
    <Modal
      title={t('inv.counts.new')}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!locationId || save.isPending} onClick={() => save.mutate()}>
          {t('inv.counts.new')}
        </Button>
      }
    >
      <Field label={t('inv.location')}>
        {() => <LocationSelect value={locationId} onChange={setLocationId} perms={['stock_counts.run']} allLabel={t('inv.pickLocation')} />}
      </Field>
      <div className="segmented">
        {(['partial', 'full'] as const).map((s) => (
          <button key={s} type="button" className={scope === s ? 'active' : ''} onClick={() => setScope(s)}>
            {s === 'full' ? t('inv.counts.full') : t('inv.counts.partial')}
          </button>
        ))}
      </div>
      <p className="muted small">{scope === 'full' ? t('inv.counts.fullHint') : t('inv.counts.partialHint')}</p>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

export function StockCountPage() {
  const { id = '' } = useParams();
  const { t, dateTime, name, number } = useI18n();
  const invalidate = useInvalidateInventory();
  const [code, setCode] = useState('');
  const [last, setLast] = useState<{ sku: string; qty: number } | null>(null);
  const [onlyVariance, setOnlyVariance] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { data: c, error, refetch } = useQuery({ queryKey: ['stock-count', id], queryFn: () => api.get<StockCountDto>(`/stock-counts/${id}`) });
  const scan = useMutation({
    mutationFn: (barcode: string) => api.post<{ sku: string; countedQty: number }>(`/stock-counts/${id}/scan`, { barcode }),
    onSuccess: (r) => {
      setLast({ sku: r.sku, qty: r.countedQty });
      setCode('');
      void refetch();
      input.current?.focus();
    },
  });
  const act = useMutation({
    mutationFn: (path: 'submit' | 'cancel') => api.post<StockCountDto>(`/stock-counts/${id}/${path}`),
    onSuccess: () => void invalidate(),
  });
  if (!c)
    return (
      <>
        <ErrorNote error={error} />
        <Loading />
      </>
    );
  const open = c.status === 'counting' || c.status === 'returned';
  const submitted = c.submittedAt !== null && !open;
  const lines = (c.lines ?? []).filter((l) => !onlyVariance || (l.variance ?? 0) !== 0);
  const current = c.approvals?.find((a) => a.status === 'pending');
  return (
    <>
      <Link to="/stock-counts" className="back-link">
        ‹ {t('inv.counts.title')}
      </Link>
      <PageHeader
        title={`${c.number} · ${c.location.code} ${name(c.location)}`}
        subtitle={`${c.scope === 'full' ? t('inv.counts.full') : t('inv.counts.partial')} · ${dateTime(c.createdAt)} · ${c.startedBy?.fullName ?? ''}`}
        actions={
          <>
            <StatusBadge status={c.status} />
            {open && (
              <>
                <Button variant="ghost" onClick={() => act.mutate('cancel')} disabled={act.isPending}>
                  {t('inv.cancelDoc')}
                </Button>
                <Button variant="primary" onClick={() => act.mutate('submit')} disabled={act.isPending || !c.lines?.length}>
                  {t('inv.submit')}
                </Button>
              </>
            )}
          </>
        }
      />
      <ErrorNote error={act.error} />
      <div className="stats">
        <Stat label={t('inv.counts.itemsCounted')} value={number(c.summary.counted)} />
        <Stat label={t('inv.counts.linesVar')} value={submitted ? number(c.summary.linesWithVariance) : '—'} />
        <Stat
          label={t('inv.counts.surplus')}
          value={submitted ? <Signed n={c.summary.surplus} /> : '—'}
          tone={c.summary.surplus ? 'warning' : undefined}
        />
        <Stat
          label={t('inv.counts.shortage')}
          value={submitted ? <Signed n={-c.summary.shortage} /> : '—'}
          tone={c.summary.shortage ? 'danger' : undefined}
        />
      </div>
      {open && (
        <Card className="scan-card">
          <form
            className="scan-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) scan.mutate(code.trim());
            }}
          >
            <input
              ref={input}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t('inv.counts.scan')}
              aria-label={t('inv.counts.scan')}
              dir="ltr"
              className="input input-scan"
            />
            <Button variant="primary" type="submit" disabled={scan.isPending}>
              {t('inv.add')}
            </Button>
          </form>
          {last && <div className="text-success small">{t('inv.counts.scanned', { sku: last.sku, qty: last.qty })}</div>}
          <ErrorNote error={scan.error} />
          <p className="muted small">{t('inv.counts.bookHint')}</p>
        </Card>
      )}
      {current && <DecidePanel request={current} />}
      {submitted && (
        <label className="check">
          <input type="checkbox" checked={onlyVariance} onChange={(e) => setOnlyVariance(e.target.checked)} />
          <span>{t('inv.counts.onlyVariance')}</span>
        </label>
      )}
      <Card padded={false}>
        {!lines.length ? (
          <Empty />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('inv.item')}</th>
                <th>{t('inv.barcode')}</th>
                <th className="num">{t('inv.counts.counted')}</th>
                <th className="num">{t('inv.counts.book')}</th>
                <th className="num">{t('inv.counts.variance')}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.variant.id} className={l.variance ? (l.variance < 0 ? 'row-short' : 'row-over') : ''}>
                  <td>
                    <ItemCell v={l.variant} />
                  </td>
                  <td className="code barcode muted">{l.variant.barcode}</td>
                  <td className="num strong">{l.countedQty}</td>
                  <td className="num">{l.bookQty ?? '—'}</td>
                  <td className={`num strong ${l.variance ? (l.variance < 0 ? 'text-danger' : 'text-warning') : 'text-success'}`}>
                    <Signed n={l.variance} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {(c.approvals?.length ?? 0) > 0 && (
        <>
          <h3 className="section-title">{t('inv.approval.history')}</h3>
          <Card>
            <ApprovalTimeline requests={c.approvals!} />
          </Card>
        </>
      )}
    </>
  );
}
