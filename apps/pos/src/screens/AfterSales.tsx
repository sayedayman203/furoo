import { useCallback, useState } from 'react';
import { checkAfterSales, type PosCatalogItem, type RuleViolation, type SaleDto } from '@mbr/shared';
import { useI18n, type MessageKey } from '../i18n';
import { ApiError, api, isNetworkError } from '../lib/api';
import { addItem, basketTotals, type Basket, type CartLine } from '../lib/basket';
import { db } from '../lib/db';
import { useWedgeScanner } from '../scan/scanner';
import { useTill } from '../till';
import { findItem } from './Sell';

interface OriginalLine {
  id: string;
  variantId: string;
  qty: number;
  returnedQty: number;
  unitPrice: string;
  discountPct: number;
  item: PosCatalogItem | undefined;
}

interface Original {
  id: string;
  receiptNo: string;
  locationId: string;
  currency: string;
  occurredAt: string;
  lines: OriginalLine[];
}

/**
 * Returns and exchanges (SRS 4.3/4.4). An exchange is ONE document: the items
 * coming back (negative lines, priced exactly as on the original receipt) and
 * the new items, so the customer pays or receives only the difference. The
 * tenant's rules (windows, any-branch vs selling branch, product flags) are
 * checked here with the same function the server re-runs on sync.
 */
export function AfterSalesModal({ onCancel, onContinue, locked }: { onCancel: () => void; onContinue: (b: Basket) => void; locked: boolean }) {
  const till = useTill();
  const { t, name, money, dateTime } = useI18n();
  const currency = till.device?.location.currency ?? '';
  const mayReturn = till.can('pos.return');
  const mayExchange = till.can('pos.exchange');
  const [kind, setKind] = useState<'return' | 'exchange'>(mayExchange ? 'exchange' : 'return');
  const [receiptNo, setReceiptNo] = useState('');
  const [original, setOriginal] = useState<Original | null>(null);
  const [back, setBack] = useState<Record<string, number>>({});
  const [newLines, setNewLines] = useState<CartLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function find() {
    setBusy(true);
    setError(null);
    setOriginal(null);
    setBack({});
    try {
      // This till's own sales are available offline.
      const local = await db.sales.where('receiptNo').equalsIgnoreCase(receiptNo.trim()).first();
      if (local && till.device) {
        const lines = await Promise.all(local.lines.filter((l) => l.qty > 0).map(async (l) => ({ ...l, item: await db.catalog.get(l.variantId) })));
        setOriginal({ id: local.id, receiptNo: local.receiptNo, locationId: till.device.location.id, currency, occurredAt: local.occurredAt, lines });
        return;
      }
      const dto = await api.get<SaleDto>(`/pos/sales/lookup?receiptNo=${encodeURIComponent(receiptNo.trim())}&deviceId=${till.device?.id}`);
      const lines = await Promise.all(
        (dto.lines ?? [])
          .filter((l) => l.qty > 0)
          .map(async (l) => ({
            id: l.id,
            variantId: l.variantId,
            qty: l.qty,
            returnedQty: l.returnedQty,
            unitPrice: l.unitPrice,
            discountPct: l.discountPct,
            item: await db.catalog.get(l.variantId),
          })),
      );
      setOriginal({ id: dto.id, receiptNo: dto.receiptNo, locationId: dto.location.id, currency: dto.currency, occurredAt: dto.occurredAt, lines });
    } catch (err) {
      setError(
        isNetworkError(err) ? t('after.needsOnline') : err instanceof ApiError && err.status === 403 ? t('after.noPermission') : t('after.notFound'),
      );
    } finally {
      setBusy(false);
    }
  }

  const violations = (l: OriginalLine, qty: number): RuleViolation[] => {
    if (!original || !till.settings || !till.device || !l.item) return [];
    return checkAfterSales({
      kind,
      original: { locationId: original.locationId, currency: original.currency, occurredAt: original.occurredAt },
      here: { locationId: till.device.location.id, currency },
      now: new Date(),
      product: { isReturnable: l.item.isReturnable, isExchangeable: l.item.isExchangeable },
      soldQty: l.qty,
      alreadyReturnedQty: l.returnedQty,
      requestedQty: Math.max(qty, 1),
      settings: till.settings,
    });
  };

  const onScan = useCallback(
    async (code: string) => {
      const item = await findItem(code);
      if (item?.price) setNewLines((ls) => addItem(ls, item));
      else setError(t('sell.notFound', { code }));
    },
    [t],
  );
  useWedgeScanner((c) => void onScan(c), kind === 'exchange' && !!original);

  const returning: CartLine[] = original
    ? original.lines
        .filter((l) => (back[l.id] ?? 0) > 0 && l.item)
        .map((l) => ({ key: l.id, item: l.item!, qty: -(back[l.id] ?? 0), unitPrice: l.unitPrice, discountPct: l.discountPct, originalLineId: l.id }))
    : [];
  const lines = kind === 'exchange' ? [...returning, ...newLines] : returning;
  const blocked = original?.lines.some((l) => (back[l.id] ?? 0) > 0 && violations(l, back[l.id] ?? 0).length > 0) ?? false;
  const total = basketTotals(lines, currency).total;
  const ready = returning.length > 0 && !blocked && (kind === 'return' || newLines.length > 0) && !(kind === 'exchange' && locked);

  return (
    <div className="modal-backdrop" role="dialog" aria-label={t('after.title')}>
      <div className="modal modal-wide">
        <header className="modal-head">
          <h2>{t('after.title')}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <div className="segmented">
          <button type="button" className={kind === 'return' ? 'active' : ''} disabled={!mayReturn} onClick={() => setKind('return')}>
            {t('after.return')}
          </button>
          <button type="button" className={kind === 'exchange' ? 'active' : ''} disabled={!mayExchange} onClick={() => setKind('exchange')}>
            {t('after.exchange')}
          </button>
        </div>
        <div className="scan-row">
          <input
            className="scan-input"
            dir="ltr"
            placeholder={t('after.receipt')}
            value={receiptNo}
            onChange={(e) => setReceiptNo(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void find()}
            autoFocus
          />
          <button type="button" className="btn btn-primary" disabled={busy || receiptNo.trim().length < 3} onClick={() => void find()}>
            {t('after.find')}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}

        {original && (
          <>
            <p className="muted">
              <span className="mono">{original.receiptNo}</span> · {dateTime(original.occurredAt)}
            </p>
            <table className="cart">
              <tbody>
                {original.lines.map((l) => {
                  const qty = back[l.id] ?? 0;
                  const v = qty > 0 ? violations(l, qty) : violations(l, 1).filter((x) => x !== 'QTY_EXCEEDED' || l.returnedQty >= l.qty);
                  const max = l.qty - l.returnedQty;
                  return (
                    <tr key={l.id} className={v.length ? 'row-blocked' : ''}>
                      <td className="grow">
                        <strong>{l.item ? name(l.item) : l.variantId}</strong>
                        <div className="muted small">
                          {l.item && `${l.item.size} · ${name({ nameEn: l.item.colourEn, nameAr: l.item.colourAr })} · `}
                          {t('after.sold', { n: l.qty })}
                          {l.returnedQty > 0 && ` · ${t('after.returned', { n: l.returnedQty })}`}
                          {l.discountPct > 0 && ` · −${l.discountPct}%`}
                        </div>
                        {v.map((x) => (
                          <div key={x} className="error-text small">
                            {t(`after.violation.${x}` as MessageKey)}
                          </div>
                        ))}
                      </td>
                      <td className="num">{money(l.unitPrice, original.currency)}</td>
                      <td>
                        <div className="stepper">
                          <button type="button" disabled={qty <= 0} onClick={() => setBack((b) => ({ ...b, [l.id]: qty - 1 }))}>
                            −
                          </button>
                          <span>{qty}</span>
                          <button
                            type="button"
                            disabled={qty >= max || (v.length > 0 && qty === 0)}
                            onClick={() => setBack((b) => ({ ...b, [l.id]: qty + 1 }))}
                          >
                            +
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {kind === 'exchange' && (
              <div className="exchange-new">
                <h3>{t('after.newItems')}</h3>
                <input
                  className="scan-input"
                  data-scan="1"
                  dir="ltr"
                  placeholder={t('sell.scan')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void onScan(e.currentTarget.value);
                      e.currentTarget.value = '';
                    }
                  }}
                />
                {newLines.map((l) => (
                  <div key={l.key} className="row-between">
                    <span>
                      {name(l.item)} <small className="muted">{l.item.size}</small> × {l.qty}
                    </span>
                    <span>
                      {money((Number(l.unitPrice) * l.qty).toFixed(2), currency)}{' '}
                      <button type="button" className="icon-btn" onClick={() => setNewLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        ×
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {lines.length > 0 && (
              <div className="due">
                <span>{kind === 'exchange' ? (Number(total) >= 0 ? t('after.customerPays') : t('after.customerGets')) : t('pay.refund')}</span>
                <strong>{money(Math.abs(Number(total)).toFixed(2), currency)}</strong>
              </div>
            )}
          </>
        )}

        <footer className="modal-foot">
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-lg"
            disabled={!ready}
            onClick={() => original && onContinue({ kind, lines, originalSaleId: original.id, originalReceiptNo: original.receiptNo })}
          >
            {t('after.continue')}
          </button>
        </footer>
      </div>
    </div>
  );
}
