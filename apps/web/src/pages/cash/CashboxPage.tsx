import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { fromMinor, toMinor, type CashboxDto, type CashboxPeriodDto, type Paginated, type RemittanceDto } from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, TextInput } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { ApprovalTimeline, LocCell, Pager, Tabs } from '../inventory/common';
import { DecidePanel, useInvalidateInventory } from '../inventory/TransferPages';

const REMIT_TONES: Record<string, 'neutral' | 'accent' | 'success' | 'warning' | 'muted'> = {
  pending_approval: 'warning',
  returned: 'warning',
  in_transit: 'accent',
  received: 'success',
  rejected: 'muted',
  cancelled: 'muted',
};

export function RemitBadge({ status }: { status: string }) {
  const { t } = useI18n();
  return <Badge tone={REMIT_TONES[status] ?? 'neutral'}>{t(`cash.remit.status.${status}` as MessageKey)}</Badge>;
}

/** Signed money that keeps its sign readable in RTL. */
export function SignedMoney({ v, currency, strong }: { v: string | null; currency: string; strong?: boolean }) {
  const { money } = useI18n();
  if (v === null) return <>—</>;
  const n = Number(v);
  const cls = n < 0 ? 'text-danger' : n > 0 ? 'text-success' : 'muted';
  return (
    <bdi dir="ltr" className={`${cls} ${strong ? 'strong' : ''}`}>
      {n > 0 ? '+' : ''}
      {money(v, currency)}
    </bdi>
  );
}

export function CashboxPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'boxes' | 'remittances'>('boxes');
  const [period, setPeriod] = useState<string | null>(null);
  const [closing, setClosing] = useState<CashboxDto | null>(null);
  const [remittance, setRemittance] = useState<string | null>(null);
  const boxes = useQuery({ queryKey: ['cashboxes'], queryFn: () => api.get<CashboxDto[]>('/cashboxes') });
  const inbox = useQuery({ queryKey: ['approvals', 'inbox'], queryFn: () => api.get<{ process: string }[]>('/approvals/inbox') });
  const waiting = (inbox.data ?? []).filter((r) => r.process === 'remittance').length;

  return (
    <>
      <PageHeader title={t('cash.title')} subtitle={t('cash.subtitle')} />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'boxes', label: t('cash.boxes'), count: boxes.data?.length },
          { id: 'remittances', label: t('cash.remittances'), count: waiting || undefined },
        ]}
      />
      {tab === 'boxes' ? (
        <Boxes boxes={boxes.data} loading={boxes.isLoading} error={boxes.error} onPeriod={setPeriod} onClose={setClosing} />
      ) : (
        <Remittances onOpen={setRemittance} />
      )}
      {period && <PeriodModal id={period} onClose={() => setPeriod(null)} onRemittance={(id) => setRemittance(id)} />}
      {closing && <CloseModal box={closing} onClose={() => setClosing(null)} />}
      {remittance && <RemittanceModal id={remittance} onClose={() => setRemittance(null)} />}
    </>
  );
}

function Boxes({
  boxes,
  loading,
  error,
  onPeriod,
  onClose,
}: {
  boxes?: CashboxDto[];
  loading: boolean;
  error: unknown;
  onPeriod: (id: string) => void;
  onClose: (b: CashboxDto) => void;
}) {
  const { t, money, dateTime, number } = useI18n();
  const { can } = useAuth();
  return (
    <>
      <ErrorNote error={error} />
      <Card padded={false} className="table-scroll">
        {loading ? (
          <Loading />
        ) : !boxes?.length ? (
          <Empty>{t('cash.noBoxes')}</Empty>
        ) : (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>{t('dash.branch')}</th>
                <th className="num">{t('cash.balance')}</th>
                <th>{t('cash.period')}</th>
                <th>{t('cash.openSince')}</th>
                <th className="num">{t('cash.shifts')}</th>
                <th className="num">{t('cash.expensesOut')}</th>
                <th>{t('cash.lastClose')}</th>
                <th className="num">{t('cash.lastVariance')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {boxes.map((b) => (
                <tr key={b.location.id} className="clickable" onClick={() => b.openPeriod && onPeriod(b.openPeriod.id)}>
                  <td>
                    <LocCell loc={b.location} />
                    {b.pendingRemittances > 0 && (
                      <div>
                        <Badge tone="accent">
                          {t('cash.pendingRemit')}: {b.pendingRemittances}
                        </Badge>
                      </div>
                    )}
                  </td>
                  <td className="num strong">{money(b.balance, b.currency)}</td>
                  <td className="code">{b.openPeriod?.number ?? '—'}</td>
                  <td className="muted small">{b.openPeriod ? dateTime(b.openPeriod.openedAt) : '—'}</td>
                  <td className="num">{b.openPeriod ? number(b.openPeriod.shiftsClosed) : '—'}</td>
                  <td className="num">{b.openPeriod ? <SignedMoney v={b.openPeriod.expenses} currency={b.currency} /> : '—'}</td>
                  <td className="muted small">{b.lastClosedAt ? dateTime(b.lastClosedAt) : '—'}</td>
                  <td className="num">
                    <SignedMoney v={b.lastVariance} currency={b.currency} />
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {can('cashbox.remit', b.location.id) && Number(b.balance) > 0 && (
                      <Button className="btn-sm" variant="primary" onClick={() => onClose(b)}>
                        {t('cash.closeRemit')}
                      </Button>
                    )}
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

function PeriodSummary({ p }: { p: CashboxPeriodDto }) {
  const { t, money } = useI18n();
  const cells: [string, React.ReactNode][] = [
    [t('cash.opening'), money(p.openingBalance, p.currency)],
    [t('cash.inflows'), <SignedMoney key="i" v={p.inflows} currency={p.currency} />],
    [t('cash.expensesOut'), <SignedMoney key="e" v={p.expenses} currency={p.currency} />],
    [t('cash.expected'), <strong key="x">{money(p.expected, p.currency)}</strong>],
  ];
  if (p.status === 'closed') {
    cells.push(
      [t('cash.counted'), money(p.countedCash ?? '0', p.currency)],
      [t('cash.variance'), <SignedMoney key="v" v={p.variance} currency={p.currency} strong />],
      [t('cash.remitted'), money(p.remitted ?? '0', p.currency)],
      [t('cash.carried'), money(p.carriedOver ?? '0', p.currency)],
    );
  }
  return (
    <div className="kv-grid">
      {cells.map(([k, v]) => (
        <div key={k} className="kv">
          <span className="muted small">{k}</span>
          <span>{v}</span>
        </div>
      ))}
    </div>
  );
}

function PeriodModal({ id, onClose, onRemittance }: { id: string; onClose: () => void; onRemittance: (id: string) => void }) {
  const { t, money, dateTime, name } = useI18n();
  const [current, setCurrent] = useState(id);
  const q = useQuery({ queryKey: ['cashbox-period', current], queryFn: () => api.get<CashboxPeriodDto>(`/cashbox-periods/${current}`) });
  const p = q.data;
  const history = useQuery({
    queryKey: ['cashbox-periods', p?.location.id],
    enabled: !!p,
    queryFn: () => api.get<Paginated<CashboxPeriodDto>>(`/cashbox-periods?locationId=${p!.location.id}&pageSize=10`),
  });
  return (
    <Modal title={p ? `${t('cash.ledger')} — ${p.location.code} ${name(p.location)}` : t('cash.ledger')} onClose={onClose} wide>
      <ErrorNote error={q.error} />
      {!p ? (
        <Loading />
      ) : (
        <>
          <div className="row-gap">
            <span className="code strong">{p.number}</span>
            <Badge tone={p.status === 'open' ? 'accent' : 'muted'}>{t(`cash.periodStatus.${p.status}` as MessageKey)}</Badge>
            <span className="muted small">
              {dateTime(p.openedAt)}
              {p.closedAt && ` → ${dateTime(p.closedAt)}`}
            </span>
            {p.remittanceId && (
              <button type="button" className="link small" onClick={() => onRemittance(p.remittanceId!)}>
                {t('cash.remit.number')}
              </button>
            )}
          </div>
          <PeriodSummary p={p} />
          <div className="table-scroll ledger">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>{t('inv.created')}</th>
                  <th>{t('cash.movement')}</th>
                  <th>{t('exp.description')}</th>
                  <th className="num">{t('exp.amount')}</th>
                  <th className="num">{t('cash.runningBalance')}</th>
                </tr>
              </thead>
              <tbody>
                {(p.movements ?? []).map((m) => (
                  <tr key={m.id}>
                    <td className="muted small nowrap">{dateTime(m.createdAt)}</td>
                    <td>{t(`cash.kind.${m.kind}` as MessageKey)}</td>
                    <td className="small">
                      {m.refNumber && <span className="code">{m.refNumber}</span>}{' '}
                      {m.note && m.note !== m.refNumber && <span className="muted">{m.note}</span>}
                      {m.user && <div className="muted small">{m.user.fullName}</div>}
                    </td>
                    <td className="num">
                      <SignedMoney v={m.amount} currency={p.currency} />
                    </td>
                    <td className="num strong">{money(m.balance, p.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(history.data?.items.length ?? 0) > 1 && (
            <>
              <h4 className="subhead">{t('cash.history')}</h4>
              <div className="chips">
                {history.data!.items.map((h) => (
                  <button key={h.id} type="button" className={`chip ${h.id === current ? 'chip-active' : ''}`} onClick={() => setCurrent(h.id)}>
                    <span className="code">{h.number}</span>
                    {h.variance && Number(h.variance) !== 0 && (
                      <span className={Number(h.variance) < 0 ? 'text-danger' : 'text-success'}>
                        {' '}
                        <bdi dir="ltr">{money(h.variance, h.currency)}</bdi>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function CloseModal({ box, onClose }: { box: CashboxDto; onClose: () => void }) {
  const { t, money, name } = useI18n();
  const invalidate = useInvalidateInventory();
  const cur = box.currency;
  const keepDefault = cur === 'SAR' ? 200 : 500;
  const [counted, setCounted] = useState(box.balance);
  const [remit, setRemit] = useState(fromMinor(Math.max(0, toMinor(box.balance, cur) - toMinor(keepDefault, cur)), cur));
  const [destination, setDestination] = useState<'head_office' | 'bank'>('head_office');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const variance = counted ? fromMinor(toMinor(counted, cur) - toMinor(box.balance, cur), cur) : '0';
  const keep = counted && remit ? fromMinor(toMinor(counted, cur) - toMinor(remit, cur), cur) : '0';
  const needsNote = Number(variance) !== 0 && !note.trim();
  const close = useMutation({
    mutationFn: () =>
      api.post(`/cashboxes/${box.location.id}/close`, {
        countedCash: counted,
        remitAmount: remit,
        destination,
        reference: reference.trim() || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={t('cash.close.title', { branch: `${box.location.code} ${name(box.location)}` })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={close.isPending || needsNote || !Number(remit) || Number(keep) < 0} onClick={() => close.mutate()}>
            {t('cash.close.submit')}
          </Button>
        </>
      }
    >
      <div className="close-preview">
        <span className="muted small">{t('cash.expected')}</span>
        <strong>{money(box.balance, cur)}</strong>
        <span className="muted small">{t('cash.variance')}</span>
        <SignedMoney v={variance} currency={cur} strong />
      </div>
      <div className="form-grid">
        <Field label={t('cash.close.counted')}>
          {(id) => <TextInput id={id} inputMode="decimal" dir="ltr" value={counted} onChange={(e) => setCounted(e.target.value)} />}
        </Field>
        <Field label={t('cash.close.remit')} hint={`${t('cash.close.keep')}: ${money(keep, cur)}`}>
          {(id) => <TextInput id={id} inputMode="decimal" dir="ltr" value={remit} onChange={(e) => setRemit(e.target.value)} />}
        </Field>
        <Field label={t('cash.close.destination')}>
          {(id) => (
            <Select id={id} value={destination} onChange={(e) => setDestination(e.target.value as 'head_office' | 'bank')}>
              <option value="head_office">{t('cash.dest.head_office')}</option>
              <option value="bank">{t('cash.dest.bank')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('cash.close.reference')}>
          {(id) => <TextInput id={id} value={reference} onChange={(e) => setReference(e.target.value)} />}
        </Field>
      </div>
      <Field label={t('cash.close.note')} hint={needsNote ? t('cash.close.noteRequired') : undefined}>
        {(id) => <TextInput id={id} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      <ErrorNote error={close.error} />
    </Modal>
  );
}

function Remittances({ onOpen }: { onOpen: (id: string) => void }) {
  const { t, money, dateTime } = useI18n();
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['remittances', page],
    queryFn: () => api.get<Paginated<RemittanceDto>>(`/remittances?page=${page}&pageSize=20`),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <ErrorNote error={q.error} />
      <Card padded={false}>
        {q.isLoading ? (
          <Loading />
        ) : !q.data?.items.length ? (
          <Empty />
        ) : (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>{t('cash.remit.number')}</th>
                <th>{t('dash.branch')}</th>
                <th>{t('cash.close.destination')}</th>
                <th>{t('inv.status')}</th>
                <th className="num">{t('cash.remit.amount')}</th>
                <th className="num">{t('cash.remit.received')}</th>
                <th className="num">{t('cash.remit.difference')}</th>
                <th>{t('inv.created')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => onOpen(r.id)}>
                  <td className="code strong nowrap">
                    {r.number}
                    <div className="muted small">{r.periodNumber}</div>
                  </td>
                  <td>
                    <LocCell loc={r.location} />
                  </td>
                  <td>
                    {t(`cash.dest.${r.destination}` as MessageKey)}
                    {r.reference && <div className="muted small code">{r.reference}</div>}
                  </td>
                  <td>
                    <RemitBadge status={r.status} />
                  </td>
                  <td className="num strong">{money(r.amount, r.currency)}</td>
                  <td className="num">{r.receivedAmount ? money(r.receivedAmount, r.currency) : '—'}</td>
                  <td className="num">{r.difference && Number(r.difference) !== 0 ? <SignedMoney v={r.difference} currency={r.currency} /> : '—'}</td>
                  <td className="muted small nowrap">
                    {dateTime(r.createdAt)}
                    <div>{r.requestedBy?.fullName}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {q.data && <Pager page={page} total={q.data.total} pageSize={q.data.pageSize} onPage={setPage} />}
    </>
  );
}

function RemittanceModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, money, dateTime, name } = useI18n();
  const invalidate = useInvalidateInventory();
  const q = useQuery({ queryKey: ['remittance', id], queryFn: () => api.get<RemittanceDto>(`/remittances/${id}`) });
  const r = q.data;
  const [received, setReceived] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: (p: { path: string; body: unknown }) => api.post(`/remittances/${id}/${p.path}`, p.body),
    onSuccess: () => void invalidate(),
  });
  if (!r)
    return (
      <Modal title={t('cash.remit.number')} onClose={onClose} wide>
        <ErrorNote error={q.error} />
        <Loading />
      </Modal>
    );
  const current = r.approvals?.find((a) => a.status === 'pending');
  const value = received ?? r.amount;
  return (
    <Modal title={`${t('cash.remit.number')} ${r.number} — ${r.location.code} ${name(r.location)}`} onClose={onClose} wide>
      <div className="row-gap">
        <RemitBadge status={r.status} />
        <strong>{money(r.amount, r.currency)}</strong>
        <span className="muted">→ {t(`cash.dest.${r.destination}` as MessageKey)}</span>
        {r.reference && <span className="code muted">{r.reference}</span>}
        <span className="muted small">{dateTime(r.createdAt)}</span>
      </div>
      {r.note && <p className="muted">“{r.note}”</p>}
      {r.status === 'in_transit' && <p className="muted small">{t('cash.remit.inTransitHint')}</p>}
      {r.status === 'received' && (
        <div className="kv-grid">
          <div className="kv">
            <span className="muted small">{t('cash.remit.received')}</span>
            <strong>{money(r.receivedAmount ?? '0', r.currency)}</strong>
          </div>
          <div className="kv">
            <span className="muted small">{t('cash.remit.difference')}</span>
            <SignedMoney v={r.difference} currency={r.currency} strong />
          </div>
          <div className="kv">
            <span className="muted small">{r.receivedBy?.fullName}</span>
            <span className="small">{r.receivedAt && dateTime(r.receivedAt)}</span>
          </div>
        </div>
      )}
      {current && <DecidePanel request={current} />}
      {current?.ownRequest && <p className="muted small">{t('inv.approval.ownRequest')}</p>}
      {r.canConfirm && (
        <div className="decide card card-padded">
          <strong>{t('cash.remit.confirmTitle', { number: r.number })}</strong>
          <div className="form-grid">
            <Field label={t('cash.remit.receivedAmount')}>
              {(fid) => <TextInput id={fid} dir="ltr" inputMode="decimal" value={value} onChange={(e) => setReceived(e.target.value)} />}
            </Field>
            <Field label={t('cash.close.note')}>{(fid) => <TextInput id={fid} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          </div>
          <div className="row-gap">
            <Button
              variant="primary"
              disabled={act.isPending}
              onClick={() => act.mutate({ path: 'confirm', body: { receivedAmount: value, note: note.trim() || undefined } })}
            >
              {t('cash.remit.confirm')}
            </Button>
          </div>
        </div>
      )}
      {r.status === 'returned' && (
        <div className="row-gap">
          <Button
            variant="primary"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: 'resubmit', body: { destination: r.destination, reference: r.reference ?? undefined } })}
          >
            {t('cash.remit.resubmit')}
          </Button>
          <Button variant="danger" disabled={act.isPending} onClick={() => act.mutate({ path: 'cancel', body: {} })}>
            {t('cash.remit.cancel')}
          </Button>
        </div>
      )}
      <ErrorNote error={act.error} />
      <ApprovalTimeline requests={r.approvals ?? []} />
    </Modal>
  );
}
