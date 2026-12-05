import { useEffect, useState } from 'react';
import { toMinor, type ShiftSummary } from '@mbr/shared';
import { useI18n } from '../i18n';
import { useTill } from '../till';

/** End of shift (FR-POS-06): count the drawer, see the variance, close. */
export function CloseShiftModal({ onCancel }: { onCancel: () => void }) {
  const till = useTill();
  const { t, money, time } = useI18n();
  const currency = till.device?.location.currency ?? '';
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [summary, setSummary] = useState<(ShiftSummary & { salesCount: number }) | null>(null);
  const valid = /^\d{1,10}(\.\d{1,3})?$/.test(counted.trim());
  const { shiftSummary } = till;

  useEffect(() => {
    void shiftSummary(valid ? counted.trim() : null).then(setSummary);
  }, [shiftSummary, counted, valid]);

  const variance = summary?.variance ?? null;
  const varianceMinor = variance === null ? 0 : toMinor(variance, currency);
  const needsNote = valid && varianceMinor !== 0 && !note.trim();

  return (
    <div className="modal-backdrop" role="dialog" aria-label={t('shift.closeTitle')}>
      <div className="modal">
        <header className="modal-head">
          <h2>{t('shift.closeTitle')}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <p className="muted">
          {till.shift && t('shift.since', { time: time(till.shift.openedAt) })} · {summary && t('shift.salesCount', { n: summary.salesCount })}
        </p>
        <p className="muted small">{t('shift.closeSubtitle')}</p>
        {summary && (
          <dl className="summary">
            <dt>{t('shift.float')}</dt>
            <dd>{money(summary.openingFloat, currency)}</dd>
            <dt>{t('pay.cash')}</dt>
            <dd>{money(summary.byMethod.cash, currency)}</dd>
            <dt>{t('pay.card')}</dt>
            <dd className="muted">{money(summary.byMethod.card, currency)}</dd>
            <dt>{t('pay.ewallet')}</dt>
            <dd className="muted">{money(summary.byMethod.ewallet, currency)}</dd>
            <dt>
              <strong>{t('shift.expected')}</strong>
            </dt>
            <dd>
              <strong>{money(summary.expectedCash, currency)}</strong>
            </dd>
          </dl>
        )}
        <label className="field">
          <span>
            {t('shift.counted')} ({currency})
          </span>
          <input className="input-xl" inputMode="decimal" dir="ltr" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus />
        </label>
        {valid && variance !== null && (
          <div className={`variance ${varianceMinor < 0 ? 'short' : varianceMinor > 0 ? 'over' : 'ok'}`}>
            <span>
              {t('shift.variance')} · {varianceMinor < 0 ? t('shift.short') : varianceMinor > 0 ? t('shift.over') : t('shift.balanced')}
            </span>
            <strong>{money(variance, currency)}</strong>
          </div>
        )}
        {valid && varianceMinor !== 0 && (
          <label className="field">
            <span>{t('shift.note')}</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
          </label>
        )}
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-danger btn-lg"
            disabled={!valid || needsNote}
            onClick={() => void till.closeShift(counted.trim(), note.trim() || null)}
          >
            {t('shift.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}
