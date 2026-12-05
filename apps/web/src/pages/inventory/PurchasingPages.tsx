import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CURRENCY_CODES, type GoodsReceiptDto, type Paginated, type PurchaseOrderDto, type SupplierDto } from '@mbr/shared';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Button, Card, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Select, TextInput } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import { ItemCell, LineEditor, LocCell, LocationSelect, Pager, StatusBadge, Tabs, type DraftLine } from './common';

type Tab = 'orders' | 'receipts' | 'suppliers';

function useInvalidatePurchasing() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['purchase-orders', 'purchase-order', 'goods-receipts', 'suppliers', 'stock', 'stock-summary', 'pos-alerts'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

export function PurchasingPage() {
  const { t, money, number, dateTime } = useI18n();
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('orders');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<'po' | 'manufacture' | 'supplier' | null>(null);
  const [paying, setPaying] = useState<SupplierDto | null>(null);
  const orders = useQuery({
    queryKey: ['purchase-orders', page],
    enabled: tab === 'orders',
    queryFn: () => api.get<Paginated<PurchaseOrderDto>>(`/purchase-orders?page=${page}&pageSize=20`),
    placeholderData: keepPreviousData,
  });
  const receipts = useQuery({
    queryKey: ['goods-receipts', page],
    enabled: tab === 'receipts',
    queryFn: () => api.get<Paginated<GoodsReceiptDto>>(`/goods-receipts?page=${page}&pageSize=20`),
    placeholderData: keepPreviousData,
  });
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api.get<{ items: SupplierDto[] }>('/suppliers') });
  const canBuy = can('purchases.manage');

  return (
    <>
      <PageHeader
        title={t('inv.pur.title')}
        subtitle={t('inv.pur.subtitle')}
        actions={
          canBuy && (
            <>
              <Button onClick={() => setModal('manufacture')}>{t('inv.pur.manufacture')}</Button>
              <Button variant="primary" onClick={() => setModal('po')}>
                <Icon name="plus" size={16} /> {t('inv.pur.newPo')}
              </Button>
            </>
          )
        }
      />
      <Tabs
        value={tab}
        onChange={(v) => {
          setTab(v);
          setPage(1);
        }}
        tabs={[
          { id: 'orders', label: t('inv.pur.orders') },
          { id: 'receipts', label: t('inv.pur.receipts') },
          { id: 'suppliers', label: t('inv.pur.suppliers'), count: suppliers.data?.items.length },
        ]}
      />
      {tab === 'orders' && (
        <>
          <ErrorNote error={orders.error} />
          <Card padded={false}>
            {orders.isLoading ? (
              <Loading />
            ) : !orders.data?.items.length ? (
              <Empty />
            ) : (
              <table className="table table-hover">
                <thead>
                  <tr>
                    <th>{t('inv.number')}</th>
                    <th>{t('inv.pur.supplier')}</th>
                    <th>{t('inv.pur.receiveAt')}</th>
                    <th>{t('inv.status')}</th>
                    <th className="num">{t('inv.pur.ordered')}</th>
                    <th className="num">{t('inv.received')}</th>
                    <th className="num">{t('inv.pur.total')}</th>
                    <th>{t('inv.created')}</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.data.items.map((po) => (
                    <tr key={po.id} className="clickable" onClick={() => setOpen(po.id)}>
                      <td className="code strong">{po.number}</td>
                      <td>
                        <strong>{po.supplier.code}</strong> <span className="muted">{po.supplier.name}</span>
                      </td>
                      <td>
                        <LocCell loc={po.location} />
                      </td>
                      <td>
                        <StatusBadge status={po.status} />
                      </td>
                      <td className="num">{number(po.qtyOrdered)}</td>
                      <td className="num">{number(po.qtyReceived)}</td>
                      <td className="num">{money(po.total, po.currency)}</td>
                      <td className="muted small nowrap">{dateTime(po.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {orders.data && <Pager page={page} total={orders.data.total} pageSize={orders.data.pageSize} onPage={setPage} />}
        </>
      )}
      {tab === 'receipts' && (
        <>
          <ErrorNote error={receipts.error} />
          <Card padded={false}>
            {receipts.isLoading ? (
              <Loading />
            ) : !receipts.data?.items.length ? (
              <Empty />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('inv.number')}</th>
                    <th>{t('inv.status')}</th>
                    <th>{t('inv.pur.supplier')}</th>
                    <th>{t('inv.location')}</th>
                    <th className="num">{t('inv.qty')}</th>
                    <th className="num">{t('inv.pur.total')}</th>
                    <th>{t('inv.date')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {receipts.data.items.map((gr) => (
                    <tr key={gr.id}>
                      <td className="code strong">
                        {gr.number}
                        {gr.purchaseOrder && <div className="muted small">{gr.purchaseOrder.number}</div>}
                      </td>
                      <td>
                        <Badge tone={gr.kind === 'manufacture' ? 'accent' : 'neutral'}>
                          {gr.kind === 'manufacture' ? t('inv.pur.kind.manufacture') : t('inv.pur.kind.purchase')}
                        </Badge>
                      </td>
                      <td>{gr.supplier ? gr.supplier.name : '—'}</td>
                      <td>
                        <LocCell loc={gr.location} />
                      </td>
                      <td className="num">{number(gr.totalQty)}</td>
                      <td className="num">{gr.totalCost && gr.currency ? money(gr.totalCost, gr.currency) : '—'}</td>
                      <td className="muted small nowrap">
                        {dateTime(gr.receivedAt)}
                        <div>{gr.receivedBy?.fullName}</div>
                      </td>
                      <td className="cell-actions">
                        <Link className="btn btn-ghost btn-sm" to={`/labels?receiptId=${gr.id}&locationId=${gr.location.id}`}>
                          {t('inv.stock.printLabels')}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {receipts.data && <Pager page={page} total={receipts.data.total} pageSize={receipts.data.pageSize} onPage={setPage} />}
        </>
      )}
      {tab === 'suppliers' && (
        <>
          {can('suppliers.manage') && (
            <div className="toolbar">
              <Button onClick={() => setModal('supplier')}>
                <Icon name="plus" size={16} /> {t('inv.pur.newSupplier')}
              </Button>
            </div>
          )}
          <Card padded={false}>
            {!suppliers.data?.items.length ? (
              <Empty />
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('inv.pur.code')}</th>
                    <th>{t('inv.pur.name')}</th>
                    <th>{t('inv.pur.phone')}</th>
                    <th className="num">{t('inv.pur.receivedValue')}</th>
                    <th className="num">{t('inv.pur.paid')}</th>
                    <th className="num">{t('inv.pur.owed')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {suppliers.data.items.map((s) => (
                    <tr key={s.id}>
                      <td className="code strong">{s.code}</td>
                      <td>{s.name}</td>
                      <td className="muted code">{s.phone ?? '—'}</td>
                      <td className="num">{s.balances.map((b) => money(b.received, b.currency)).join(' · ') || '—'}</td>
                      <td className="num">{s.balances.map((b) => money(b.paid, b.currency)).join(' · ') || '—'}</td>
                      <td className="num strong">
                        {s.balances.map((b) => (
                          <div key={b.currency} className={Number(b.owed) > 0 ? 'text-warning' : ''}>
                            {money(b.owed, b.currency)}
                          </div>
                        ))}
                        {!s.balances.length && '—'}
                      </td>
                      <td className="cell-actions">
                        {can('suppliers.manage') && (
                          <Button className="btn-sm" onClick={() => setPaying(s)}>
                            {t('inv.pur.pay')}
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
      )}
      {open && <PoModal id={open} onClose={() => setOpen(null)} />}
      {modal === 'po' && <PoForm suppliers={suppliers.data?.items ?? []} onClose={() => setModal(null)} />}
      {modal === 'manufacture' && <ManufactureForm onClose={() => setModal(null)} />}
      {modal === 'supplier' && <SupplierForm onClose={() => setModal(null)} />}
      {paying && <PaymentForm supplier={paying} onClose={() => setPaying(null)} />}
    </>
  );
}

function PoModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, money, dateTime, name } = useI18n();
  const { can } = useAuth();
  const invalidate = useInvalidatePurchasing();
  const [receiving, setReceiving] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [invoiceNo, setInvoiceNo] = useState('');
  const [close, setClose] = useState(false);
  const { data: po } = useQuery({ queryKey: ['purchase-order', id], queryFn: () => api.get<PurchaseOrderDto>(`/purchase-orders/${id}`) });
  const receive = useMutation({
    mutationFn: () =>
      api.post(`/purchase-orders/${id}/receive`, {
        lines: Object.entries(qty).map(([variantId, q]) => ({ variantId, qty: q })),
        invoiceNo: invoiceNo.trim() || undefined,
        close,
      }),
    onSuccess: () => {
      setReceiving(false);
      void invalidate();
    },
  });
  const cancel = useMutation({ mutationFn: () => api.post(`/purchase-orders/${id}/cancel`), onSuccess: () => void invalidate() });
  if (!po)
    return (
      <Modal title={t('inv.pur.orders')} onClose={onClose}>
        <Loading />
      </Modal>
    );
  const openPo = po.status === 'ordered' || po.status === 'partially_received';
  const canAct = openPo && can('purchases.manage', po.location.id);
  const startReceive = () => {
    setQty(Object.fromEntries((po.lines ?? []).map((l) => [l.variant.id, Math.max(0, l.qtyOrdered - l.qtyReceived)])));
    setReceiving(true);
  };
  return (
    <Modal
      title={receiving ? t('inv.pur.receiveTitle', { number: po.number }) : `${po.number} · ${po.supplier.name}`}
      onClose={onClose}
      wide
      footer={
        canAct &&
        (receiving ? (
          <>
            <Button onClick={() => setReceiving(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" onClick={() => receive.mutate()} disabled={receive.isPending}>
              {t('inv.pur.receive')}
            </Button>
          </>
        ) : (
          <>
            {po.status === 'ordered' && (
              <Button variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                {t('inv.cancelDoc')}
              </Button>
            )}
            <Button variant="primary" onClick={startReceive}>
              {t('inv.pur.receive')}
            </Button>
          </>
        ))
      }
    >
      <ErrorNote error={receive.error ?? cancel.error} />
      <dl className="dl">
        <dt>{t('inv.status')}</dt>
        <dd>
          <StatusBadge status={po.status} />
        </dd>
        <dt>{t('inv.pur.receiveAt')}</dt>
        <dd>
          {po.location.code} · {name(po.location)}
        </dd>
        <dt>{t('inv.pur.total')}</dt>
        <dd>{money(po.total, po.currency)}</dd>
        <dt>{t('inv.created')}</dt>
        <dd>
          {dateTime(po.createdAt)} · {po.createdBy?.fullName ?? '—'}
        </dd>
      </dl>
      <table className="table table-compact">
        <thead>
          <tr>
            <th>{t('inv.item')}</th>
            <th className="num">{t('inv.pur.unitCost')}</th>
            <th className="num">{t('inv.pur.ordered')}</th>
            <th className="num">{t('inv.received')}</th>
            {receiving && <th className="num">{t('inv.qty')}</th>}
          </tr>
        </thead>
        <tbody>
          {po.lines?.map((l) => (
            <tr key={l.variant.id}>
              <td>
                <ItemCell v={l.variant} />
              </td>
              <td className="num">{money(l.unitCost, po.currency)}</td>
              <td className="num">{l.qtyOrdered}</td>
              <td className={`num ${l.qtyReceived < l.qtyOrdered && po.status === 'received' ? 'text-danger strong' : ''}`}>{l.qtyReceived}</td>
              {receiving && (
                <td className="num">
                  <TextInput
                    type="number"
                    min={0}
                    className="input input-qty"
                    value={qty[l.variant.id] ?? 0}
                    onChange={(e) => setQty({ ...qty, [l.variant.id]: Math.max(0, Number(e.target.value)) })}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {receiving ? (
        <>
          <Field label={t('inv.pur.invoiceNo')}>
            {(fid) => <TextInput id={fid} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} />
            <span>{t('inv.pur.close')}</span>
          </label>
        </>
      ) : (
        (po.receipts?.length ?? 0) > 0 && (
          <>
            <h3 className="section-title">{t('inv.pur.receipts')}</h3>
            <ul className="history">
              {po.receipts!.map((r) => (
                <li key={r.id}>
                  <span className="code strong">{r.number}</span>
                  <span className="muted small">
                    {dateTime(r.receivedAt)} · {r.receivedBy?.fullName} · {t('inv.units', { n: r.totalQty })}
                    {r.invoiceNo && ` · ${r.invoiceNo}`}
                  </span>
                  <Link className="link small" to={`/labels?receiptId=${r.id}&locationId=${po.location.id}`}>
                    {t('inv.stock.printLabels')}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )
      )}
    </Modal>
  );
}

function PoForm({ suppliers, onClose }: { suppliers: SupplierDto[]; onClose: () => void }) {
  const { t, money } = useI18n();
  const invalidate = useInvalidatePurchasing();
  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [currency, setCurrency] = useState<string>('EGP');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const save = useMutation({
    mutationFn: () =>
      api.post('/purchase-orders', {
        supplierId,
        locationId,
        currency,
        lines: lines.map((l) => ({ variantId: l.variant.id, qty: l.qty, unitCost: (l.unitCost ?? '').trim() || '0' })),
      }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  const total = lines.reduce((s, l) => s + l.qty * Number(l.unitCost || 0), 0);
  return (
    <Modal
      title={t('inv.pur.newPo')}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted grow">
            {t('inv.pur.total')}: <strong>{money(total, currency)}</strong>
          </span>
          <Button variant="primary" onClick={() => save.mutate()} disabled={!supplierId || !locationId || !lines.length || save.isPending}>
            {t('common.create')}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t('inv.pur.supplier')}>
          {(id) => (
            <Select id={id} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">—</option>
              {suppliers
                .filter((s) => s.isActive)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label={t('inv.pur.receiveAt')}>
          {() => <LocationSelect value={locationId} onChange={setLocationId} perms={['purchases.manage']} allLabel={t('inv.pickLocation')} />}
        </Field>
        <Field label={t('inv.pur.currency')}>
          {(id) => (
            <Select id={id} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCY_CODES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <LineEditor lines={lines} onChange={setLines} withCost />
      <ErrorNote error={save.error} />
    </Modal>
  );
}

function ManufactureForm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidatePurchasing();
  const [locationId, setLocationId] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const save = useMutation({
    mutationFn: () =>
      api.post('/goods-receipts/manufacture', {
        locationId,
        note: note.trim() || undefined,
        lines: lines.map((l) => ({ variantId: l.variant.id, qty: l.qty })),
      }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={t('inv.pur.manufacture')}
      onClose={onClose}
      wide
      footer={
        <Button variant="primary" onClick={() => save.mutate()} disabled={!locationId || !lines.length || save.isPending}>
          {t('inv.save')}
        </Button>
      }
    >
      <Field label={t('inv.pur.receiveAt')}>
        {() => <LocationSelect value={locationId} onChange={setLocationId} perms={['purchases.manage']} allLabel={t('inv.pickLocation')} />}
      </Field>
      <LineEditor lines={lines} onChange={setLines} />
      <Field label={t('inv.note')}>{(id) => <TextInput id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

function SupplierForm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidatePurchasing();
  const [d, setD] = useState({ code: '', name: '', phone: '', email: '' });
  const save = useMutation({
    mutationFn: () =>
      api.post('/suppliers', { code: d.code.trim(), name: d.name.trim(), phone: d.phone.trim() || undefined, email: d.email.trim() || undefined }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={t('inv.pur.newSupplier')}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={() => save.mutate()} disabled={!d.code.trim() || !d.name.trim() || save.isPending}>
          {t('common.create')}
        </Button>
      }
    >
      <div className="form-grid">
        {(['code', 'name', 'phone', 'email'] as const).map((k) => (
          <Field key={k} label={t(`inv.pur.${k}`)}>
            {(id) => <TextInput id={id} value={d[k]} dir={k === 'name' ? undefined : 'ltr'} onChange={(e) => setD({ ...d, [k]: e.target.value })} />}
          </Field>
        ))}
      </div>
      <ErrorNote error={save.error} />
    </Modal>
  );
}

function PaymentForm({ supplier, onClose }: { supplier: SupplierDto; onClose: () => void }) {
  const { t } = useI18n();
  const invalidate = useInvalidatePurchasing();
  const [currency, setCurrency] = useState<string>(supplier.balances[0]?.currency ?? 'EGP');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const save = useMutation({
    mutationFn: () => api.post(`/suppliers/${supplier.id}/payments`, { currency, amount: amount.trim(), reference: reference.trim() || undefined }),
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });
  return (
    <Modal
      title={`${t('inv.pur.pay')} · ${supplier.name}`}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={() => save.mutate()} disabled={!(Number(amount) > 0) || save.isPending}>
          {t('inv.save')}
        </Button>
      }
    >
      <div className="form-grid">
        <Field label={t('inv.pur.currency')}>
          {(id) => (
            <Select id={id} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCY_CODES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('inv.pur.amount')}>
          {(id) => <TextInput id={id} inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label={t('inv.pur.reference')}>{(id) => <TextInput id={id} value={reference} onChange={(e) => setReference(e.target.value)} />}</Field>
      </div>
      <ErrorNote error={save.error} />
    </Modal>
  );
}
