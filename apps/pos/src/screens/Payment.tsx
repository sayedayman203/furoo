import { useMemo, useState } from 'react';
import { changeDue, fromMinor, mobileSchema, toMinor, type PaymentMethod, type ReceiptData } from '@mbr/shared';
import { useI18n } from '../i18n';
import { basketTotals, buildReceiptData, buildSale, type Basket, type PaymentEntry } from '../lib/basket';
import { useTill } from '../till';

export interface Completed {
  receipt: ReceiptData;
  change: string | null;
}

const METHODS: PaymentMethod[] = ['cash', 'card', 'ewallet'];

/**
 * Settles a basket: cash / card / e-wallet only (no credit, FR-POS-05), split
 * payments allowed. For a refund (return, or an exchange to a cheaper item)
 * the amount is negative and paid back the same way.
 */
export function PaymentModal({
  basket,
  onCancel,
  onDone,
  onCustomer,
}: {
  basket: Basket;
  onCancel: () => void;
  onDone: (c: Completed) => void;
  onCustomer: (c: Basket['customer']) => void;
}) {
  const till = useTill();
  const { t, money } = useI18n();
  const currency = till.device?.location.currency ?? '';
  const total = basketTotals(basket.lines, currency).total;
  const totalMinor = toMinor(total, currency);
  const refund = totalMinor < 0;

  const [payments, setPayments] = useState<PaymentEntry[]>([]);
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [amount, setAmount] = useState(fromMinor(Math.abs(totalMinor), currency));
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [customerName, setCustomerName] = useState(basket.customer?.name ?? '');
  const [mobile, setMobile] = useState(basket.customer?.mobile ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const paidMinor = payments.reduce((s, p) => s + toMinor(p.amount, currency), 0);
  const remainingMinor = totalMinor - paidMinor;
  const amountValid =
    /^\d{1,10}(\.\d{1,3})?$/.test(amount.trim()) && toMinor(amount, currency) > 0 && toMinor(amount, currency) <= Math.abs(remainingMinor);
  const change = useMemo(
    () => (method === 'cash' && tendered && !refund ? changeDue(amount, tendered, currency) : null),
    [method, tendered, refund, amount, currency],
  );
  const customerValid = (!customerName && !mobile) || (customerName.trim() && mobileSchema.safeParse(mobile).success);

  function addPayment(): PaymentEntry[] {
    if (!amountValid) return payments;
    const signed = refund ? `-${amount.trim()}` : amount.trim();
    const next = [
      ...payments,
      { method, amount: signed, tendered: method === 'cash' && tendered && !refund ? tendered : undefined, reference: reference || undefined },
    ];
    setPayments(next);
    const left = totalMinor - next.reduce((s, p) => s + toMinor(p.amount, currency), 0);
    setAmount(fromMinor(Math.abs(left), currency));
    setTendered('');
    setReference('');
    return next;
  }

  async function complete() {
    if (!till.shift || !till.me || !till.device) return;
    let final = payments;
    if (remainingMinor !== 0) final = addPayment();
    if (final.reduce((s, p) => s + toMinor(p.amount, currency), 0) !== totalMinor) return;
    setBusy(true);
    setError(null);
    try {
      const customer = customerName.trim() && mobile.trim() ? { name: customerName.trim(), mobile: mobile.trim() } : null;
      const b = { ...basket, customer };
      onCustomer(customer);
      const receiptNo = await till.nextReceiptNo();
      const occurredAt = new Date().toISOString();
      const sale = buildSale(b, { receiptNo, shiftId: till.shift.id, cashierId: till.me.user.id }, final);
      const receipt = buildReceiptData(b, sale, {
        tenantName: till.me.tenant.name,
        branch: { code: till.device.location.code, nameEn: till.device.location.nameEn, nameAr: till.device.location.nameAr },
        cashierName: till.me.user.fullName,
        currency,
        occurredAt,
      });
      await till.recordSale(sale, receipt);
      onDone({ receipt, change: receipt.payments.find((p) => p.change)?.change ?? null });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  const canComplete =
    !busy && customerValid && (remainingMinor === 0 || (amountValid && toMinor(amount, currency) === Math.abs(remainingMinor)) || totalMinor === 0);

  return (
    <div className="modal-backdrop" role="dialog" aria-label={t('pay.title')}>
      <div className="modal">
        <header className="modal-head">
          <h2>{t('pay.title')}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <div className="due">
          <span>{refund ? t('pay.refund') : t('pay.due')}</span>
          <strong>{money(fromMinor(Math.abs(totalMinor), currency), currency)}</strong>
        </div>

        {payments.length > 0 && (
          <ul className="paid">
            {payments.map((p, i) => (
              <li key={i} className="row-between">
                <span>{t(`pay.${p.method}`)}</span>
                <span>{money(p.amount, currency)}</span>
              </li>
            ))}
            <li className="row-between muted">
              <span>{t('pay.remaining')}</span>
              <span>{money(fromMinor(remainingMinor, currency), currency)}</span>
            </li>
          </ul>
        )}

        {totalMinor !== 0 && remainingMinor !== 0 && (
          <>
            <div className="segmented">
              {METHODS.map((m) => (
                <button key={m} type="button" className={m === method ? 'active' : ''} onClick={() => setMethod(m)}>
                  {t(`pay.${m}`)}
                </button>
              ))}
            </div>
            <div className="grid-2">
              <label className="field">
                <span>{refund ? t('pay.refund') : t('pay.due')}</span>
                <input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              {method === 'cash' && !refund ? (
                <label className="field">
                  <span>{t('pay.tendered')}</span>
                  <input inputMode="decimal" dir="ltr" value={tendered} onChange={(e) => setTendered(e.target.value)} autoFocus />
                </label>
              ) : method !== 'cash' ? (
                <label className="field">
                  <span>{t('pay.reference')}</span>
                  <input dir="ltr" value={reference} maxLength={64} onChange={(e) => setReference(e.target.value)} />
                </label>
              ) : (
                <span />
              )}
            </div>
            {change && Number(change) > 0 && (
              <div className="change">
                {t('pay.change')}: <strong>{money(change, currency)}</strong>
              </div>
            )}
            {amountValid && toMinor(amount, currency) < Math.abs(remainingMinor) && (
              <button type="button" className="btn btn-sm" onClick={() => addPayment()}>
                + {t(`pay.${method}`)}
              </button>
            )}
          </>
        )}

        <fieldset className="customer">
          <legend>{t('sell.customer')}</legend>
          <div className="grid-2">
            <input placeholder={t('sell.customerName')} value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={120} />
            <input placeholder={t('sell.customerMobile')} value={mobile} onChange={(e) => setMobile(e.target.value)} dir="ltr" inputMode="tel" />
          </div>
        </fieldset>

        {error && <p className="error-text">{error}</p>}
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary btn-lg" disabled={!canComplete} onClick={() => void complete()}>
            {t('pay.complete')}
          </button>
        </footer>
      </div>
    </div>
  );
}
