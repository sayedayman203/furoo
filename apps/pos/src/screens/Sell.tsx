import { useCallback, useEffect, useRef, useState } from 'react';
import { buildReceipt, type PosCatalogItem } from '@mbr/shared';
import { useLiveQuery } from 'dexie-react-hooks';
import { useI18n } from '../i18n';
import { addItem, basketTotals, type Basket, type CartLine } from '../lib/basket';
import { db } from '../lib/db';
import { printReceipt } from '../print/printer';
import { cameraScanSupported, CameraScanner, useWedgeScanner } from '../scan/scanner';
import { useTill } from '../till';
import { AfterSalesModal } from './AfterSales';
import { CloseShiftModal } from './CloseShift';
import { PaymentModal, type Completed } from './Payment';
import { SyncPanel, TopBar } from './TopBar';

export async function findItem(code: string): Promise<PosCatalogItem | undefined> {
  const c = code.trim();
  if (!c) return undefined;
  return (await db.catalog.where('barcode').equals(c).first()) ?? (await db.catalog.where('sku').equalsIgnoreCase(c).first());
}

type Modal = null | 'pay' | 'after' | 'close' | 'sync';

export function SellScreen() {
  const till = useTill();
  const { t, name, money, time, locale } = useI18n();
  const currency = till.device?.location.currency ?? '';
  const [basket, setBasket] = useState<Basket>({ kind: 'sale', lines: [] });
  const [modal, setModal] = useState<Modal>(null);
  const [camera, setCamera] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'warn'; text: string } | null>(null);
  const [code, setCode] = useState('');
  const [query, setQuery] = useState('');
  const [done, setDone] = useState<Completed | null>(null);
  const scanBox = useRef<HTMLInputElement>(null);

  const locked = till.offline?.level === 'locked';
  const totals = basketTotals(basket.lines, currency);
  const mayDiscount = till.can('pos.discount');

  const results = useLiveQuery(async () => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return db.catalog
      .filter((c) => c.isActive && (c.nameEn.toLowerCase().includes(q) || c.nameAr.includes(q) || c.sku.toLowerCase().includes(q)))
      .limit(12)
      .toArray();
  }, [query]);

  const add = useCallback(
    (item: PosCatalogItem) => {
      if (!item.price) {
        setMessage({ kind: 'error', text: t('sell.noPrice', { currency }) });
        return;
      }
      const inCart = basket.lines.filter((l) => l.item.variantId === item.variantId).reduce((n, l) => n + l.qty, 0);
      // The branch sells only its own stock; the cached level is advisory (the server never rejects a sale).
      // Units held for customer reservations (approved at head office) are not sellable here.
      const reserved = item.reserved ?? 0;
      const free = item.onHand - reserved - inCart;
      setMessage(
        free <= 0
          ? {
              kind: 'warn',
              text:
                reserved > 0 && item.onHand - inCart > 0
                  ? t('sell.reservedStock', { n: reserved })
                  : t('sell.lowStock', { n: item.onHand - reserved - inCart }),
            }
          : null,
      );
      setDone(null);
      setBasket((b) => ({ ...b, lines: addItem(b.lines, item) }));
    },
    [basket.lines, currency, t],
  );

  const onScan = useCallback(
    async (raw: string) => {
      const item = await findItem(raw);
      if (item) add(item);
      else setMessage({ kind: 'error', text: t('sell.notFound', { code: raw }) });
    },
    [add, t],
  );

  useWedgeScanner((c) => void onScan(c), modal === null && !camera);
  useEffect(() => {
    if (modal === null) scanBox.current?.focus();
  }, [modal, basket]);

  const setLine = (key: string, patch: Partial<CartLine>) =>
    setBasket((b) => ({ ...b, lines: b.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  const removeLine = (key: string) => setBasket((b) => ({ ...b, lines: b.lines.filter((l) => l.key !== key) }));

  async function completed(c: Completed) {
    setModal(null);
    setDone(c);
    setBasket({ kind: 'sale', lines: [] });
    setMessage(null);
  }

  async function print(c: Completed) {
    if (!till.settings) return;
    const doc = buildReceipt(c.receipt, till.settings, locale);
    await printReceipt(doc, { openDrawer: c.receipt.payments.some((p) => p.method === 'cash') });
  }

  return (
    <div className="till">
      <TopBar onOpenSync={() => setModal('sync')} />

      {till.offline && till.offline.level !== 'ok' && (
        <div className={`banner ${locked ? 'banner-danger' : 'banner-warn'}`} role="status">
          {locked
            ? t('sell.locked', { hours: Math.floor(till.offline.hoursSinceSync) })
            : t('sell.alert', { hours: Math.floor(till.offline.hoursSinceSync), time: time(till.offline.lockAt) })}
          <button type="button" className="btn btn-sm" onClick={() => void till.syncNow()}>
            {t('sync.now')}
          </button>
        </div>
      )}

      <main className="till-main">
        <section className="cart-pane">
          <div className="scan-row">
            <input
              ref={scanBox}
              data-scan="1"
              className="scan-input"
              placeholder={t('sell.scan')}
              value={code}
              dir="ltr"
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void onScan(code);
                  setCode('');
                }
              }}
            />
            {cameraScanSupported() && (
              <button type="button" className="btn" onClick={() => setCamera(true)}>
                {t('sell.camera')}
              </button>
            )}
            <input className="search-input" placeholder={t('sell.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {!!results?.length && (
            <div className="results">
              {results.map((r) => (
                <button
                  type="button"
                  key={r.variantId}
                  className="result"
                  onClick={() => {
                    add(r);
                    setQuery('');
                  }}
                >
                  <span className="swatch" style={{ background: r.colourHex ?? '#ccc' }} />
                  <span>
                    {name(r)}{' '}
                    <small className="muted">
                      {r.size} · {name({ nameEn: r.colourEn, nameAr: r.colourAr })}
                    </small>
                  </span>
                  <span className="price">{r.price ? money(r.price, currency) : '—'}</span>
                </button>
              ))}
            </div>
          )}
          {message && <div className={`toast toast-${message.kind}`}>{message.text}</div>}

          {basket.lines.length === 0 ? (
            <div className="empty">
              {done ? (
                <div className="done">
                  <strong>{t('pay.done')}</strong>
                  <span className="mono">{done.receipt.receiptNo}</span>
                  <span className="big">{money(done.receipt.total, currency)}</span>
                  {done.change && Number(done.change) > 0 && (
                    <span>
                      {t('pay.change')}: <strong>{money(done.change, currency)}</strong>
                    </span>
                  )}
                  <div className="row">
                    <button type="button" className="btn btn-primary" onClick={() => void print(done)}>
                      {t('pay.print')}
                    </button>
                    <button type="button" className="btn" onClick={() => setDone(null)}>
                      {t('pay.next')}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted">{t('sell.empty')}</p>
              )}
            </div>
          ) : (
            <table className="cart">
              <tbody>
                {basket.lines.map((l, i) => (
                  <tr key={l.key}>
                    <td>
                      <span className="swatch" style={{ background: l.item.colourHex ?? '#ccc' }} />
                    </td>
                    <td className="grow">
                      <strong>{name(l.item)}</strong>
                      <div className="muted small">
                        {l.item.size} · {name({ nameEn: l.item.colourEn, nameAr: l.item.colourAr })} · <span className="mono">{l.item.sku}</span> ·{' '}
                        {t('sell.stock', { n: l.item.onHand - (l.item.reserved ?? 0) })}
                        {(l.item.reserved ?? 0) > 0 && <span className="warn-text"> · {t('sell.reserved', { n: l.item.reserved })}</span>}
                      </div>
                    </td>
                    <td>
                      <div className="stepper">
                        <button type="button" onClick={() => (l.qty > 1 ? setLine(l.key, { qty: l.qty - 1 }) : removeLine(l.key))} aria-label="-">
                          −
                        </button>
                        <span>{l.qty}</span>
                        <button type="button" onClick={() => setLine(l.key, { qty: l.qty + 1 })} aria-label="+">
                          +
                        </button>
                      </div>
                    </td>
                    <td>
                      <label
                        className="disc"
                        title={mayDiscount ? t('sell.discountMax', { n: l.item.maxDiscountPct }) : t('sell.discountNotAllowed')}
                      >
                        <input
                          type="number"
                          min={0}
                          max={l.item.maxDiscountPct}
                          step={1}
                          value={l.discountPct || ''}
                          placeholder="0"
                          disabled={!mayDiscount || l.item.maxDiscountPct === 0}
                          onChange={(e) => {
                            // Per-product cap (FR-POS-04): the till never lets a cashier exceed it.
                            const v = Math.max(0, Math.min(l.item.maxDiscountPct, Math.round(Number(e.target.value) * 100) / 100 || 0));
                            setLine(l.key, { discountPct: v });
                          }}
                        />
                        <span>%</span>
                      </label>
                      {mayDiscount && <div className="muted small">{t('sell.discountMax', { n: l.item.maxDiscountPct })}</div>}
                    </td>
                    <td className="num">
                      {Number(totals.lines[i]!.discountAmount) > 0 && (
                        <s className="muted small">{money((Number(l.unitPrice) * l.qty).toFixed(2), currency)}</s>
                      )}
                      <div>
                        <strong>{money(totals.lines[i]!.lineTotal, currency)}</strong>
                      </div>
                    </td>
                    <td>
                      <button type="button" className="icon-btn" onClick={() => removeLine(l.key)} aria-label="remove">
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <aside className="side-pane">
          <div className="totals">
            <div className="row-between">
              <span>{t('sell.items', { n: basket.lines.reduce((n, l) => n + l.qty, 0) })}</span>
            </div>
            <div className="row-between">
              <span>{t('sell.subtotal')}</span>
              <span>{money(totals.subtotal, currency)}</span>
            </div>
            {Number(totals.discountTotal) > 0 && (
              <div className="row-between discount">
                <span>{t('sell.discountTotal')}</span>
                <span>−{money(totals.discountTotal, currency)}</span>
              </div>
            )}
            <div className="row-between grand">
              <span>{t('common.total')}</span>
              <span>{money(totals.total, currency)}</span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-xl btn-block"
            disabled={!basket.lines.length || locked || !till.can('pos.sell')}
            onClick={() => setModal('pay')}
          >
            {t('sell.pay')}
          </button>
          <div className="side-actions">
            <button type="button" className="btn btn-block" disabled={!basket.lines.length} onClick={() => setBasket({ kind: 'sale', lines: [] })}>
              {t('sell.clear')}
            </button>
            <button
              type="button"
              className="btn btn-block"
              disabled={!(till.can('pos.return') || till.can('pos.exchange'))}
              onClick={() => setModal('after')}
            >
              {t('sell.afterSales')}
            </button>
            <button type="button" className="btn btn-block" onClick={() => setModal('close')}>
              {t('sell.closeShift')}
            </button>
          </div>
        </aside>
      </main>

      {modal === 'pay' && (
        <PaymentModal
          basket={basket}
          onCancel={() => setModal(null)}
          onDone={(c) => void completed(c)}
          onCustomer={(customer) => setBasket((b) => ({ ...b, customer }))}
        />
      )}
      {modal === 'after' && (
        <AfterSalesModal
          locked={locked}
          onCancel={() => setModal(null)}
          onContinue={(b) => {
            setBasket(b);
            setModal('pay');
          }}
        />
      )}
      {modal === 'close' && <CloseShiftModal onCancel={() => setModal(null)} />}
      {modal === 'sync' && <SyncPanel onClose={() => setModal(null)} />}
      {camera && (
        <CameraScanner
          label={t('common.close')}
          onClose={() => setCamera(false)}
          onScan={(c) => {
            setCamera(false);
            void onScan(c);
          }}
        />
      )}
    </div>
  );
}
