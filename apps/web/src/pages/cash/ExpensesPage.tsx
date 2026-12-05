import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApprovalRequestDto, ExpenseCategoryDto, ExpenseDto, ExpenseLimitDto, Paginated, TenantSettings } from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Checkbox, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, TextInput } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { ApprovalTimeline, LocCell, LocationSelect, Pager, Tabs, useScopedLocations } from '../inventory/common';
import { DecidePanel, useInvalidateInventory } from '../inventory/TransferPages';

const TONES: Record<string, 'neutral' | 'accent' | 'success' | 'warning' | 'muted'> = {
  pending_approval: 'warning',
  returned: 'warning',
  paid: 'success',
  rejected: 'muted',
  cancelled: 'muted',
};

function ExpenseBadge({ status }: { status: string }) {
  const { t } = useI18n();
  return <Badge tone={TONES[status] ?? 'neutral'}>{t(`exp.status.${status}` as MessageKey)}</Badge>;
}

const useCategoriesQ = () => useQuery({ queryKey: ['expense-categories'], queryFn: () => api.get<ExpenseCategoryDto[]>('/expense-categories') });

export function ExpensesPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const [tab, setTab] = useState<'awaiting' | 'all' | 'settings'>('awaiting');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const inbox = useQuery({ queryKey: ['approvals', 'inbox'], queryFn: () => api.get<ApprovalRequestDto[]>('/approvals/inbox') });
  const mine = (inbox.data ?? []).filter((r) => r.process === 'expense');
  const tabs: { id: 'awaiting' | 'all' | 'settings'; label: string; count?: number }[] = [
    { id: 'awaiting', label: t('exp.awaiting'), count: mine.length },
    { id: 'all', label: t('exp.all') },
  ];
  if (can('settings.manage')) tabs.push({ id: 'settings', label: t('exp.settings') });

  return (
    <>
      <PageHeader
        title={t('exp.title')}
        subtitle={t('exp.subtitle')}
        actions={
          can('expenses.record') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('exp.new')}
            </Button>
          )
        }
      />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'awaiting' && <ExpenseList status="pending_approval" onOpen={setOpen} />}
      {tab === 'all' && <ExpenseList onOpen={setOpen} />}
      {tab === 'settings' && <ExpenseSettings />}
      {open && <ExpenseModal id={open} onClose={() => setOpen(null)} />}
      {creating && <ExpenseForm onClose={() => setCreating(false)} />}
    </>
  );
}

function ExpenseList({ status, onOpen }: { status?: string; onOpen: (id: string) => void }) {
  const { t, money, name } = useI18n();
  const [page, setPage] = useState(1);
  const [locationId, setLocationId] = useState('');
  const q = useQuery({
    queryKey: ['expenses', status, page, locationId],
    queryFn: () =>
      api.get<Paginated<ExpenseDto>>(
        `/expenses?page=${page}&pageSize=20${status ? `&status=${status}` : ''}${locationId ? `&locationId=${locationId}` : ''}`,
      ),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      {!status && (
        <div className="toolbar">
          <LocationSelect value={locationId} onChange={(v) => (setLocationId(v), setPage(1))} />
        </div>
      )}
      <ErrorNote error={q.error} />
      <Card padded={false}>
        {q.isLoading ? (
          <Loading />
        ) : !q.data?.items.length ? (
          <Empty>{t('exp.none')}</Empty>
        ) : (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>{t('exp.number')}</th>
                <th>{t('exp.date')}</th>
                <th>{t('dash.branch')}</th>
                <th>{t('exp.category')}</th>
                <th>{t('exp.description')}</th>
                <th className="num">{t('exp.amount')}</th>
                <th>{t('inv.status')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((e) => (
                <tr key={e.id} className="clickable" onClick={() => onOpen(e.id)}>
                  <td className="code strong nowrap">{e.number}</td>
                  <td className="nowrap small">{e.spentOn}</td>
                  <td>
                    <LocCell loc={e.location} />
                  </td>
                  <td>{name(e.category)}</td>
                  <td>
                    {e.description}
                    <div className="muted small">
                      {e.payee}
                      {e.payee && e.requestedBy ? ' · ' : ''}
                      {e.requestedBy?.fullName}
                    </div>
                  </td>
                  <td className="num strong nowrap">
                    {money(e.amount, e.currency)}
                    {(e.overLimit.perExpense || e.overLimit.monthly) && (
                      <div>
                        <Badge tone="warning">{e.overLimit.perExpense ? t('exp.overPer') : t('exp.overMonth')}</Badge>
                      </div>
                    )}
                  </td>
                  <td>
                    <ExpenseBadge status={e.status} />
                    {!e.hasReceipt && <div className="muted small">{t('exp.noReceipt')}</div>}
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

function ExpenseForm({ onClose, edit }: { onClose: () => void; edit?: ExpenseDto }) {
  const { t, name } = useI18n();
  const invalidate = useInvalidateInventory();
  const branches = useScopedLocations(['expenses.record']).filter((l) => l.type === 'branch');
  const cats = useCategoriesQ();
  const [locationId, setLocationId] = useState(edit?.location.id ?? '');
  const [categoryId, setCategoryId] = useState(edit?.category.id ?? '');
  const [amount, setAmount] = useState(edit?.amount ?? '');
  const [description, setDescription] = useState(edit?.description ?? '');
  const [payee, setPayee] = useState(edit?.payee ?? '');
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!locationId && branches[0]) setLocationId(branches[0].id);
  }, [branches, locationId]);
  useEffect(() => {
    if (!categoryId && cats.data?.[0]) setCategoryId(cats.data[0].id);
  }, [cats.data, categoryId]);
  const branch = branches.find((b) => b.id === locationId);
  const save = useMutation({
    mutationFn: async () => {
      if (edit) {
        await api.patch(`/expenses/${edit.id}`, { categoryId, amount, description, payee: payee.trim() || undefined });
        if (file) {
          const f = new FormData();
          f.append('receipt', file);
          await api.upload(`/expenses/${edit.id}/receipt`, f);
        }
        return api.post(`/expenses/${edit.id}/resubmit`, {});
      }
      const f = new FormData();
      f.append('locationId', locationId);
      f.append('categoryId', categoryId);
      f.append('amount', amount);
      f.append('description', description);
      if (payee.trim()) f.append('payee', payee.trim());
      if (file) f.append('receipt', file);
      return api.upload('/expenses', f);
    },
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={edit ? `${edit.number} — ${t('exp.resubmit')}` : t('exp.new')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={save.isPending || !locationId || !categoryId || !Number(amount) || !description.trim()}
            onClick={() => save.mutate()}
          >
            {edit ? t('exp.resubmit') : t('exp.create')}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t('dash.branch')}>
          {(id) => (
            <Select id={id} value={locationId} disabled={!!edit} onChange={(e) => setLocationId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {name(b)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('exp.category')}>
          {(id) => (
            <Select id={id} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {(cats.data ?? [])
                .filter((c) => c.isActive)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {name(c)}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label={`${t('exp.amount')}${branch?.currency ? ` (${branch.currency})` : ''}`}>
          {(id) => <TextInput id={id} dir="ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label={t('exp.payee')}>{(id) => <TextInput id={id} value={payee} onChange={(e) => setPayee(e.target.value)} />}</Field>
      </div>
      <Field label={t('exp.description')}>{(id) => <TextInput id={id} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      <Field label={t('exp.receipt')} hint="JPG / PNG / WebP / PDF, ≤ 5 MB">
        {(id) => (
          <input
            id={id}
            className="input"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            capture="environment"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        )}
      </Field>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

function ReceiptPreview({ e }: { e: ExpenseDto }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (!e.hasReceipt) return <span className="muted small">{t('exp.noReceipt')}</span>;
  if (!url)
    return (
      <>
        <Button
          className="btn-sm"
          onClick={() =>
            api
              .blob(`/expenses/${e.id}/receipt`)
              .then((b) => (setType(b.type), setUrl(URL.createObjectURL(b))))
              .catch(setErr)
          }
        >
          {t('exp.receiptView')} {e.receiptName && <span className="muted small">({e.receiptName})</span>}
        </Button>
        <ErrorNote error={err} />
      </>
    );
  return type.startsWith('image/') ? (
    <img className="receipt-img" src={url} alt={e.receiptName ?? 'receipt'} />
  ) : (
    <a className="link" href={url} target="_blank" rel="noreferrer">
      {e.receiptName}
    </a>
  );
}

function ExpenseModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, money, name, dateTime } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidateInventory();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['expense', id], queryFn: () => api.get<ExpenseDto>(`/expenses/${id}`) });
  const cancel = useMutation({ mutationFn: () => api.post(`/expenses/${id}/cancel`, {}), onSuccess: () => void invalidate() });
  const e = q.data;
  if (!e)
    return (
      <Modal title={t('exp.title')} onClose={onClose} wide>
        <ErrorNote error={q.error} />
        <Loading />
      </Modal>
    );
  if (editing) return <ExpenseForm edit={e} onClose={() => setEditing(false)} />;
  const current = e.approvals?.find((a) => a.status === 'pending');
  const mayEdit = can('expenses.record', e.location.id);
  return (
    <Modal title={`${e.number} — ${e.location.code} ${name(e.location)}`} onClose={onClose} wide>
      <div className="row-gap">
        <ExpenseBadge status={e.status} />
        <strong className="kpi-value-sm">{money(e.amount, e.currency)}</strong>
        <span>{name(e.category)}</span>
        <span className="muted small">{e.spentOn}</span>
        {e.overLimit.perExpense && <Badge tone="warning">{t('exp.overPer')}</Badge>}
        {e.overLimit.monthly && <Badge tone="warning">{t('exp.overMonth')}</Badge>}
      </div>
      <div className="grid-2 expense-detail">
        <div>
          <p className="strong">{e.description}</p>
          <p className="muted small">
            {e.payee && `${t('exp.payee')}: ${e.payee} · `}
            {e.requestedBy?.fullName} · {dateTime(e.createdAt)}
          </p>
          {e.paidAt && <p className="text-success small">{t('exp.paidFrom', { date: dateTime(e.paidAt) })}</p>}
        </div>
        <div className="receipt-box">
          <ReceiptPreview e={e} />
        </div>
      </div>
      {current && <DecidePanel request={current} />}
      {current?.ownRequest && <p className="muted small">{t('inv.approval.ownRequest')}</p>}
      {mayEdit && (e.status === 'returned' || e.status === 'pending_approval') && (
        <div className="row-gap">
          {e.status === 'returned' && (
            <Button variant="primary" onClick={() => setEditing(true)}>
              {t('exp.resubmit')}
            </Button>
          )}
          <Button variant="danger" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {t('exp.cancel')}
          </Button>
        </div>
      )}
      <ErrorNote error={cancel.error} />
      <ApprovalTimeline requests={e.approvals ?? []} />
    </Modal>
  );
}

function ExpenseSettings() {
  const { t, money, name } = useI18n();
  const qc = useQueryClient();
  const cats = useCategoriesQ();
  const limits = useQuery({ queryKey: ['expense-limits'], queryFn: () => api.get<ExpenseLimitDto[]>('/expense-limits') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<TenantSettings>('/settings') });
  const [draft, setDraft] = useState<Record<string, { perExpense: string; monthly: string }>>({});
  const [newCat, setNewCat] = useState({ nameEn: '', nameAr: '' });
  const saveLimit = useMutation({
    mutationFn: (p: { locationId: string; perExpense: string; monthly: string }) =>
      api.put(`/expense-limits/${p.locationId}`, { perExpense: p.perExpense || null, monthly: p.monthly || null }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['expense-limits'] }),
  });
  const addCat = useMutation({
    mutationFn: () => api.post('/expense-categories', { ...newCat, isActive: true }),
    onSuccess: () => {
      setNewCat({ nameEn: '', nameAr: '' });
      void qc.invalidateQueries({ queryKey: ['expense-categories'] });
    },
  });
  const toggleCat = useMutation({
    mutationFn: (c: ExpenseCategoryDto) => api.patch(`/expense-categories/${c.id}`, { nameEn: c.nameEn, nameAr: c.nameAr, isActive: !c.isActive }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['expense-categories'] }),
  });
  const patchSettings = useMutation({
    mutationFn: (body: unknown) => api.patch<TenantSettings>('/settings', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['settings'] }),
  });
  const s = settings.data;

  return (
    <div className="stack">
      <Card>
        <h3 className="card-title">{t('exp.rules')}</h3>
        {s && (
          <div className="stack-sm">
            <Checkbox
              label={t('exp.fourEyes')}
              checked={s.approvals.fourEyes}
              onChange={(e) => patchSettings.mutate({ approvals: { fourEyes: e.target.checked } })}
            />
            <Checkbox
              label={t('exp.receiptRequired')}
              checked={s.cash.receiptRequired}
              onChange={(e) => patchSettings.mutate({ cash: { receiptRequired: e.target.checked } })}
            />
            <label className="row-gap small">
              {t('exp.shortageAbove')}
              <TextInput
                className="input input-qty"
                type="number"
                min={0}
                defaultValue={s.cash.shortageAlertAbove}
                onBlur={(e) => patchSettings.mutate({ cash: { shortageAlertAbove: Math.max(0, Number(e.target.value) || 0) } })}
              />
            </label>
          </div>
        )}
        <ErrorNote error={patchSettings.error} />
      </Card>

      <Card padded={false}>
        <h3 className="card-title card-title-padded">{t('exp.limits')}</h3>
        {limits.isLoading ? (
          <Loading />
        ) : (
          <table className="table table-compact">
            <thead>
              <tr>
                <th>{t('dash.branch')}</th>
                <th>{t('exp.perExpense')}</th>
                <th>{t('exp.monthly')}</th>
                <th className="num">{t('exp.monthSpent')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(limits.data ?? []).map((l) => {
                const d = draft[l.location.id] ?? { perExpense: l.perExpense ?? '', monthly: l.monthly ?? '' };
                const set = (patch: Partial<typeof d>) => setDraft({ ...draft, [l.location.id]: { ...d, ...patch } });
                return (
                  <tr key={l.location.id}>
                    <td>
                      <LocCell loc={l.location} />
                    </td>
                    <td>
                      <TextInput
                        className="input input-money"
                        dir="ltr"
                        placeholder={t('exp.noLimit')}
                        value={d.perExpense}
                        onChange={(e) => set({ perExpense: e.target.value })}
                      />{' '}
                      <span className="muted small">{l.currency}</span>
                    </td>
                    <td>
                      <TextInput
                        className="input input-money"
                        dir="ltr"
                        placeholder={t('exp.noLimit')}
                        value={d.monthly}
                        onChange={(e) => set({ monthly: e.target.value })}
                      />
                    </td>
                    <td className="num">{money(l.monthSpent, l.currency)}</td>
                    <td>
                      {draft[l.location.id] && (
                        <Button className="btn-sm" variant="primary" onClick={() => saveLimit.mutate({ locationId: l.location.id, ...d })}>
                          {t('exp.save')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <ErrorNote error={saveLimit.error} />
      </Card>

      <Card>
        <h3 className="card-title">{t('exp.categories')}</h3>
        <div className="chips">
          {(cats.data ?? []).map((c) => (
            <button
              key={c.id}
              type="button"
              className={`chip ${c.isActive ? '' : 'chip-off'}`}
              onClick={() => toggleCat.mutate(c)}
              title={c.isActive ? t('common.active') : t('common.inactive')}
            >
              {name(c)}
            </button>
          ))}
        </div>
        <div className="row-gap">
          <TextInput placeholder={t('exp.nameAr')} value={newCat.nameAr} onChange={(e) => setNewCat({ ...newCat, nameAr: e.target.value })} />
          <TextInput
            placeholder={t('exp.nameEn')}
            dir="ltr"
            value={newCat.nameEn}
            onChange={(e) => setNewCat({ ...newCat, nameEn: e.target.value })}
          />
          <Button disabled={!newCat.nameAr.trim() || !newCat.nameEn.trim() || addCat.isPending} onClick={() => addCat.mutate()}>
            <Icon name="plus" size={16} /> {t('exp.addCategory')}
          </Button>
        </div>
        <ErrorNote error={addCat.error ?? toggleCat.error} />
      </Card>
    </div>
  );
}
