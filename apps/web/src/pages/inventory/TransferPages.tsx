import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  tenantSettingsSchema,
  type ApprovalRequestDto,
  type Paginated,
  type ReservationDto,
  type TenantSettings,
  type TransferDto,
} from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, TextInput } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import {
  AnyLocationSelect,
  ApprovalTimeline,
  ItemCell,
  LineEditor,
  LocCell,
  LocationSelect,
  Pager,
  SearchBox,
  Signed,
  StatusBadge,
  Tabs,
  type DraftLine,
} from './common';

const invalidateInventory = (qc: ReturnType<typeof useQueryClient>) =>
  Promise.all(
    [
      'transfers',
      'transfer',
      'approvals',
      'approval-summary',
      'reservations',
      'reservation',
      'stock-counts',
      'stock-count',
      'stock',
      'stock-summary',
      'pos-alerts',
      // M4: the same decide panel approves expenses and remittances.
      'expenses',
      'expense',
      'cashboxes',
      'cashbox-period',
      'remittances',
      'remittance',
      'dashboard',
    ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
  );

export function useInvalidateInventory() {
  const qc = useQueryClient();
  return () => invalidateInventory(qc);
}

/** Approve / reject / return the current stage of a request the viewer can act on. */
export function DecidePanel({ request }: { request: ApprovalRequestDto }) {
  const { t, name } = useI18n();
  const invalidate = useInvalidateInventory();
  const [comment, setComment] = useState('');
  const decide = useMutation({
    mutationFn: (action: 'approve' | 'reject' | 'return') =>
      api.post<ApprovalRequestDto>(`/approvals/${request.id}/decide`, { action, comment: comment.trim() || undefined }),
    onSuccess: () => {
      setComment('');
      void invalidate();
    },
  });
  if (request.status !== 'pending' || !request.canAct) return null;
  const stage = request.stages.find((s) => s.stageNo === request.currentStage);
  return (
    <div className="decide card card-padded">
      <div className="decide-head">
        <strong>{t('inv.approval.yourTurn')}</strong>
        {stage && (
          <span className="muted small">
            {t('inv.approval.stage', { n: stage.stageNo })} · {name(stage)}
          </span>
        )}
      </div>
      <TextInput
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder={t('inv.approval.comment')}
        aria-label={t('inv.approval.comment')}
      />
      <ErrorNote error={decide.error} />
      <div className="row-gap">
        <Button variant="primary" onClick={() => decide.mutate('approve')} disabled={decide.isPending}>
          {t('inv.approval.approve')}
        </Button>
        <Button onClick={() => decide.mutate('return')} disabled={decide.isPending || !comment.trim()}>
          {t('inv.approval.return')}
        </Button>
        <Button variant="danger" onClick={() => decide.mutate('reject')} disabled={decide.isPending || !comment.trim()}>
          {t('inv.approval.reject')}
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- transfers

export function TransfersPage() {
  const { t, dateTime, number } = useI18n();
  const { can } = useAuth();
  const [tab, setTab] = useState<'inbox' | 'all'>('inbox');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const inbox = useQuery({ queryKey: ['approvals', 'inbox'], queryFn: () => api.get<ApprovalRequestDto[]>('/approvals/inbox') });
  const list = useQuery({
    queryKey: ['transfers', page, locationId],
    enabled: tab === 'all',
    queryFn: () => api.get<Paginated<TransferDto>>(`/transfers?page=${page}&pageSize=20${locationId ? `&locationId=${locationId}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const canRequest = can('transfers.request');
  // Money approvals (expenses, remittances) live on the cash pages.
  const pending = (inbox.data ?? []).filter((r) => r.process !== 'expense' && r.process !== 'remittance');

  return (
    <>
      <PageHeader
        title={t('inv.transfers.title')}
        subtitle={t('inv.transfers.subtitle')}
        actions={
          canRequest && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('inv.transfers.new')}
            </Button>
          )
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'inbox', label: t('inv.transfers.inbox'), count: pending.length },
          { id: 'all', label: t('inv.transfers.all') },
        ]}
      />
      {tab === 'inbox' ? (
        <>
          <ErrorNote error={inbox.error} />
          {inbox.isLoading ? (
            <Loading />
          ) : !pending.length ? (
            <Card>
              <Empty>{t('inv.transfers.inboxEmpty')}</Empty>
            </Card>
          ) : (
            <div className="inbox">
              {pending.map((r) => (
                <InboxCard key={r.id} r={r} onOpen={() => (r.process === 'transfer' ? setOpen(r.documentId) : undefined)} />
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="toolbar">
            <LocationSelect
              value={locationId}
              onChange={(v) => {
                setLocationId(v);
                setPage(1);
              }}
            />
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
                    <th>{t('inv.from')}</th>
                    <th>{t('inv.to')}</th>
                    <th>{t('inv.status')}</th>
                    <th className="num">{t('inv.requested')}</th>
                    <th className="num">{t('inv.dispatched')}</th>
                    <th className="num">{t('inv.received')}</th>
                    <th>{t('inv.created')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((tr) => (
                    <tr key={tr.id} className="clickable" onClick={() => setOpen(tr.id)}>
                      <td className="code strong nowrap">
                        {tr.number}
                        {tr.reservationId && <div className="muted small">{t('inv.transfers.forReservation')}</div>}
                      </td>
                      <td>
                        <LocCell loc={tr.source} />
                      </td>
                      <td>
                        <LocCell loc={tr.destination} />
                      </td>
                      <td>
                        <StatusBadge status={tr.status} /> {tr.hasDiscrepancy && <Badge tone="warning">{t('inv.transfers.discrepancy')}</Badge>}
                      </td>
                      <td className="num">{number(tr.totals.requested)}</td>
                      <td className="num">{tr.totals.dispatched ? number(tr.totals.dispatched) : '—'}</td>
                      <td className="num">{tr.totals.received ? number(tr.totals.received) : '—'}</td>
                      <td className="muted small nowrap">
                        {dateTime(tr.createdAt)}
                        <div>{tr.requestedBy?.fullName}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {list.data && <Pager page={page} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
        </>
      )}
      {open && <TransferModal id={open} onClose={() => setOpen(null)} />}
      {creating && <TransferForm onClose={() => setCreating(false)} />}
    </>
  );
}

export function InboxCard({ r, onOpen }: { r: ApprovalRequestDto; onOpen: () => void }) {
  const { t, dateTime, name, number, money } = useI18n();
  const stage = r.stages.find((s) => s.stageNo === r.currentStage);
  return (
    <Card className="inbox-card">
      <div className="inbox-main">
        <div className="inbox-title">
          <Badge tone="accent">{t(`inv.approval.process.${r.process}` as MessageKey)}</Badge>
          <button type="button" className="link code strong" onClick={onOpen}>
            {r.documentNumber}
          </button>
          <span className="muted small">{dateTime(r.createdAt)}</span>
        </div>
        <div className="inbox-summary">{r.summary}</div>
        <div className="muted small">
          {r.requestedBy && t('inv.approval.requestedBy', { name: r.requestedBy.fullName })} ·{' '}
          {r.amount && r.currency ? t('inv.approval.amount', { amount: money(r.amount, r.currency) }) : t('inv.units', { n: number(r.qty) })}
          {stage && (
            <>
              {' '}
              · {t('inv.approval.stage', { n: stage.stageNo })}/{r.stages.length}: {name(stage)}
            </>
          )}
        </div>
      </div>
      {r.ownRequest && r.status === 'pending' && <div className="muted small">{t('inv.approval.ownRequest')}</div>}
      <DecidePanel request={r} />
    </Card>
  );
}

function TransferModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, dateTime, name } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidateInventory();
  const [mode, setMode] = useState<'view' | 'dispatch' | 'receive' | 'edit'>('view');
  const { data: tr, error } = useQuery({ queryKey: ['transfer', id], queryFn: () => api.get<TransferDto>(`/transfers/${id}`) });
  const act = useMutation({
    mutationFn: (path: string) => api.post(`/transfers/${id}/${path}`, {}),
    onSuccess: () => void invalidate(),
  });
  if (!tr)
    return (
      <Modal title={t('inv.transfers.title')} onClose={onClose} wide>
        <ErrorNote error={error} />
        <Loading />
      </Modal>
    );
  if (mode === 'dispatch' || mode === 'receive') return <QtyModal tr={tr} mode={mode} onClose={() => setMode('view')} />;
  if (mode === 'edit') return <TransferForm existing={tr} onClose={() => setMode('view')} />;
  const current = tr.approvals?.find((a) => a.status === 'pending');
  const canDispatch = tr.status === 'approved' && can('transfers.dispatch', tr.source.id);
  const canReceive =
    (tr.status === 'in_transit' || tr.status === 'partially_received') &&
    (can('transfers.dispatch', tr.destination.id) || can('transfers.request', tr.destination.id));
  const canEdit = (tr.status === 'draft' || tr.status === 'returned') && !tr.reservationId && can('transfers.request', tr.destination.id);
  const canCancel = ['draft', 'pending_approval', 'returned', 'approved'].includes(tr.status) && !tr.reservationId;
  return (
    <Modal
      title={`${tr.number} · ${tr.source.code} → ${tr.destination.code}`}
      onClose={onClose}
      wide
      footer={
        <>
          {canCancel && (
            <Button variant="ghost" onClick={() => act.mutate('cancel')} disabled={act.isPending}>
              {t('inv.cancelDoc')}
            </Button>
          )}
          {canEdit && <Button onClick={() => setMode('edit')}>{t('inv.transfers.edit')}</Button>}
          {canDispatch && (
            <Button variant="primary" onClick={() => setMode('dispatch')}>
              {t('inv.transfers.dispatch')}
            </Button>
          )}
          {canReceive && (
            <Button variant="primary" onClick={() => setMode('receive')}>
              {t('inv.transfers.receive')}
            </Button>
          )}
        </>
      }
    >
      <ErrorNote error={act.error} />
      <dl className="dl">
        <dt>{t('inv.status')}</dt>
        <dd>
          <StatusBadge status={tr.status} /> {tr.hasDiscrepancy && <Badge tone="warning">{t('inv.transfers.discrepancy')}</Badge>}
        </dd>
        <dt>{t('inv.from')}</dt>
        <dd>
          {tr.source.code} · {name(tr.source)}
        </dd>
        <dt>{t('inv.to')}</dt>
        <dd>
          {tr.destination.code} · {name(tr.destination)}
        </dd>
        <dt>{t('inv.created')}</dt>
        <dd>
          {dateTime(tr.createdAt)} · {tr.requestedBy?.fullName ?? '—'}
        </dd>
        {tr.note && (
          <>
            <dt>{t('inv.note')}</dt>
            <dd>{tr.note}</dd>
          </>
        )}
      </dl>
      <table className="table table-compact">
        <thead>
          <tr>
            <th>{t('inv.item')}</th>
            <th className="num">{t('inv.requested')}</th>
            <th className="num">{t('inv.dispatched')}</th>
            <th className="num">{t('inv.received')}</th>
            <th className="num">{t('inv.difference')}</th>
          </tr>
        </thead>
        <tbody>
          {tr.lines?.map((l) => {
            const diff = tr.status === 'received' ? l.qtyReceived - l.qtyDispatched : null;
            return (
              <tr key={l.variant.id}>
                <td>
                  <ItemCell v={l.variant} />
                </td>
                <td className="num">{l.qtyRequested}</td>
                <td className="num">{tr.dispatchedAt ? l.qtyDispatched : '—'}</td>
                <td className="num">{tr.dispatchedAt ? l.qtyReceived : '—'}</td>
                <td className={`num strong ${diff ? 'text-danger' : ''}`}>
                  <Signed n={diff} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {current && <DecidePanel request={current} />}
      <h3 className="section-title">{t('inv.approval.history')}</h3>
      <ApprovalTimeline requests={tr.approvals ?? []} />
    </Modal>
  );
}

function QtyModal({ tr, mode, onClose }: { tr: TransferDto; mode: 'dispatch' | 'receive'; onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidateInventory();
  const [qty, setQty] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      (tr.lines ?? []).map((l) => [l.variant.id, mode === 'dispatch' ? l.qtyRequested : Math.max(0, l.qtyDispatched - l.qtyReceived)]),
    ),
  );
  const [final, setFinal] = useState(true);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api.post(`/transfers/${tr.id}/${mode}`, {
        lines: Object.entries(qty).map(([variantId, q]) => ({ variantId, qty: q })),
        ...(mode === 'receive' ? { final, note: note.trim() || undefined } : {}),
      }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={t(mode === 'dispatch' ? 'inv.transfers.dispatchTitle' : 'inv.transfers.receiveTitle', { number: tr.number })}
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
            {mode === 'dispatch' ? t('inv.transfers.dispatch') : t('inv.transfers.receive')}
          </Button>
        </>
      }
    >
      <p className="muted">{mode === 'dispatch' ? t('inv.transfers.dispatchHint', { source: tr.source.code }) : t('inv.transfers.receiveHint')}</p>
      <ErrorNote error={save.error} />
      <table className="table table-compact">
        <thead>
          <tr>
            <th>{t('inv.item')}</th>
            <th className="num">{mode === 'dispatch' ? t('inv.requested') : t('inv.dispatched')}</th>
            <th className="num">{mode === 'dispatch' ? t('inv.dispatched') : t('inv.received')}</th>
          </tr>
        </thead>
        <tbody>
          {tr.lines?.map((l) => (
            <tr key={l.variant.id}>
              <td>
                <ItemCell v={l.variant} />
              </td>
              <td className="num">{mode === 'dispatch' ? l.qtyRequested : l.qtyDispatched - l.qtyReceived}</td>
              <td className="num">
                <TextInput
                  type="number"
                  min={0}
                  className="input input-qty"
                  value={qty[l.variant.id] ?? 0}
                  onChange={(e) => setQty({ ...qty, [l.variant.id]: Math.max(0, Number(e.target.value)) })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {mode === 'receive' && (
        <>
          <label className="check">
            <input type="checkbox" checked={final} onChange={(e) => setFinal(e.target.checked)} />
            <span>{t('inv.transfers.final')}</span>
          </label>
          <Field label={t('inv.note')}>{(id) => <TextInput id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </>
      )}
    </Modal>
  );
}

function TransferForm({ existing, onClose }: { existing?: TransferDto; onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidateInventory();
  const [sourceId, setSourceId] = useState(existing?.source.id ?? '');
  const [destinationId, setDestinationId] = useState(existing?.destination.id ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [lines, setLines] = useState<DraftLine[]>(() => (existing?.lines ?? []).map((l) => ({ variant: l.variant, qty: l.qtyRequested })));
  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const body = { note: note.trim() || undefined, lines: lines.filter((l) => l.qty > 0).map((l) => ({ variantId: l.variant.id, qty: l.qty })) };
      if (existing) {
        await api.put(`/transfers/${existing.id}`, body);
        if (submit) await api.post(`/transfers/${existing.id}/submit`);
        return;
      }
      await api.post('/transfers', { ...body, sourceId, destinationId, submit });
    },
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  const ready = sourceId && destinationId && lines.some((l) => l.qty > 0);
  return (
    <Modal
      title={existing ? `${t('inv.transfers.edit')} · ${existing.number}` : t('inv.transfers.newTitle')}
      onClose={onClose}
      wide
      footer={
        <>
          {!existing && (
            <Button onClick={() => save.mutate(false)} disabled={!ready || save.isPending}>
              {t('inv.saveDraft')}
            </Button>
          )}
          <Button variant="primary" onClick={() => save.mutate(true)} disabled={!ready || save.isPending}>
            {t('inv.submit')}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t('inv.from')}>
          {() =>
            existing ? (
              <TextInput value={existing.source.code} disabled />
            ) : (
              <AnyLocationSelect value={sourceId} onChange={setSourceId} exclude={destinationId} label={t('inv.from')} />
            )
          }
        </Field>
        <Field label={t('inv.to')}>
          {() =>
            existing ? (
              <TextInput value={existing.destination.code} disabled />
            ) : (
              <LocationSelect
                value={destinationId}
                onChange={setDestinationId}
                perms={['transfers.request']}
                allLabel={t('inv.pickLocation')}
                exclude={sourceId}
                label={t('inv.to')}
              />
            )
          }
        </Field>
      </div>
      {sourceId && <LineEditor lines={lines} onChange={setLines} locationId={sourceId} />}
      <Field label={t('inv.note')}>{(id) => <TextInput id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

// ---------------------------------------------------------- reservations

export function ReservationsPage() {
  const { t, dateTime } = useI18n();
  const { can } = useAuth();
  const [locationId, setLocationId] = useState('');
  const [mobile, setMobile] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: ['reservations', page, locationId, mobile],
    queryFn: () =>
      api.get<Paginated<ReservationDto>>(
        `/reservations?page=${page}&pageSize=20${locationId ? `&locationId=${locationId}` : ''}${mobile.trim() ? `&mobile=${encodeURIComponent(mobile.trim())}` : ''}`,
      ),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title={t('inv.res.title')}
        subtitle={t('inv.res.subtitle')}
        actions={
          can('transfers.request') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('inv.res.new')}
            </Button>
          )
        }
      />
      <div className="toolbar">
        <LocationSelect value={locationId} onChange={setLocationId} />
        <SearchBox value={mobile} onChange={setMobile} placeholder={t('inv.res.searchMobile')} />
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
                <th>{t('inv.customer')}</th>
                <th>{t('inv.item')}</th>
                <th>{t('inv.res.holdAt')}</th>
                <th>{t('inv.res.forBranch')}</th>
                <th>{t('inv.status')}</th>
                <th>{t('inv.expires')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => setOpen(r.id)}>
                  <td className="code strong">{r.number}</td>
                  <td>
                    <strong>{r.customer.name}</strong>
                    <div className="muted small code">{r.customer.mobile}</div>
                  </td>
                  <td>
                    <ItemCell v={r.variant} sub={` × ${r.qty}`} />
                  </td>
                  <td>
                    <LocCell loc={r.source} />
                  </td>
                  <td>
                    <LocCell loc={r.requestingLocation} />
                  </td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td className="muted small nowrap">{r.expiresAt && r.status === 'held' ? dateTime(r.expiresAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {list.data && <Pager page={page} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
      {open && <ReservationModal id={open} onClose={() => setOpen(null)} />}
      {creating && <ReservationForm onClose={() => setCreating(false)} />}
    </>
  );
}

function ReservationModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, dateTime, name } = useI18n();
  const invalidate = useInvalidateInventory();
  const { data: r } = useQuery({ queryKey: ['reservation', id], queryFn: () => api.get<ReservationDto>(`/reservations/${id}`) });
  const act = useMutation({
    mutationFn: (path: string) => api.post(`/reservations/${id}/${path}`, { reason: 'Cancelled from back office' }),
    onSuccess: () => void invalidate(),
  });
  if (!r)
    return (
      <Modal title={t('inv.res.title')} onClose={onClose}>
        <Loading />
      </Modal>
    );
  const current = r.approvals?.find((a) => a.status === 'pending');
  return (
    <Modal
      title={`${r.number} · ${r.customer.name}`}
      onClose={onClose}
      wide
      footer={
        <>
          {['pending_approval', 'returned', 'held'].includes(r.status) && (
            <Button variant="ghost" onClick={() => act.mutate('cancel')} disabled={act.isPending}>
              {t('inv.cancelDoc')}
            </Button>
          )}
          {r.status === 'returned' && (
            <Button variant="primary" onClick={() => act.mutate('resubmit')} disabled={act.isPending}>
              {t('inv.res.resubmit')}
            </Button>
          )}
        </>
      }
    >
      <ErrorNote error={act.error} />
      <div className="split-2">
        <ItemCell v={r.variant} sub={` × ${r.qty}`} />
        <StatusBadge status={r.status} />
      </div>
      <dl className="dl">
        <dt>{t('inv.customer')}</dt>
        <dd>
          {r.customer.name} · <span className="code">{r.customer.mobile}</span>
        </dd>
        <dt>{t('inv.res.holdAt')}</dt>
        <dd>
          {r.source.code} · {name(r.source)}
        </dd>
        <dt>{t('inv.res.forBranch')}</dt>
        <dd>
          {r.requestingLocation.code} · {name(r.requestingLocation)}
        </dd>
        <dt>{t('inv.expires')}</dt>
        <dd>{r.expiresAt ? dateTime(r.expiresAt) : '—'}</dd>
        <dt>{t('inv.res.transfer')}</dt>
        <dd>{r.transfer ? `${r.transfer.number} · ${t(`inv.status.${r.transfer.status}` as MessageKey)}` : '—'}</dd>
        <dt>{t('inv.created')}</dt>
        <dd>
          {dateTime(r.createdAt)} · {r.requestedBy?.fullName ?? '—'}
        </dd>
      </dl>
      {current && <DecidePanel request={current} />}
      <h3 className="section-title">{t('inv.approval.history')}</h3>
      <ApprovalTimeline requests={r.approvals ?? []} />
    </Modal>
  );
}

function ReservationForm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidateInventory();
  const settings = useQuery({ queryKey: ['settings'], queryFn: async () => tenantSettingsSchema.parse(await api.get<TenantSettings>('/settings')) });
  const [sourceId, setSourceId] = useState('');
  const [requestingLocationId, setRequesting] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [customer, setCustomer] = useState({ name: '', mobile: '' });
  const save = useMutation({
    mutationFn: () =>
      api.post('/reservations', {
        sourceId,
        requestingLocationId,
        variantId: lines[0]!.variant.id,
        qty: lines[0]!.qty,
        customer: { name: customer.name.trim(), mobile: customer.mobile.trim() },
      }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  const ready = sourceId && requestingLocationId && lines.length === 1 && lines[0]!.qty > 0 && customer.name.trim() && customer.mobile.trim();
  return (
    <Modal
      title={t('inv.res.newTitle')}
      onClose={onClose}
      wide
      footer={
        <Button variant="primary" onClick={() => save.mutate()} disabled={!ready || save.isPending}>
          {t('inv.submit')}
        </Button>
      }
    >
      <div className="form-grid">
        <Field label={t('inv.res.forBranch')}>
          {() => (
            <LocationSelect
              value={requestingLocationId}
              onChange={setRequesting}
              perms={['transfers.request']}
              allLabel={t('inv.pickLocation')}
              exclude={sourceId}
            />
          )}
        </Field>
        <Field label={t('inv.res.holdAt')}>
          {() => <AnyLocationSelect value={sourceId} onChange={setSourceId} exclude={requestingLocationId} label={t('inv.res.holdAt')} />}
        </Field>
        <Field label={t('inv.res.customerName')}>
          {(id) => <TextInput id={id} value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} />}
        </Field>
        <Field label={t('inv.mobile')}>
          {(id) => (
            <TextInput
              id={id}
              inputMode="tel"
              dir="ltr"
              value={customer.mobile}
              onChange={(e) => setCustomer({ ...customer, mobile: e.target.value })}
            />
          )}
        </Field>
      </div>
      {sourceId && <LineEditor lines={lines} onChange={(l) => setLines(l.slice(-1))} locationId={sourceId} />}
      {settings.data && <p className="muted small">{t('inv.res.holdHours', { hours: settings.data.reservations.holdHours })}</p>}
      <ErrorNote error={save.error} />
    </Modal>
  );
}
