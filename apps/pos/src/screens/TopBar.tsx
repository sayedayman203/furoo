import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { buildReceipt } from '@mbr/shared';
import { useI18n, type MessageKey } from '../i18n';
import { db } from '../lib/db';
import { hasPrinter, openDrawer, pairPrinter, printerName, printReceipt, restorePrinter, webUsbSupported } from '../print/printer';
import { useTill } from '../till';
import { LangToggle } from './Onboarding';

/** Branch, till, cashier and the always-visible connection / queue indicator. */
export function TopBar({ onOpenSync }: { onOpenSync: () => void }) {
  const till = useTill();
  const { t, name, time } = useI18n();
  const level = till.offline?.level ?? 'ok';
  const phase = till.sync.phase;
  const state = phase === 'syncing' ? 'syncing' : !till.online || phase === 'offline' ? 'offline' : phase === 'error' ? 'error' : 'online';

  return (
    <header className="topbar">
      <div className="topbar-start">
        <span className="brand-mark">ف</span>
        <div>
          <strong>{till.device && name(till.device.location)}</strong>
          <div className="muted small">
            {till.device && t('till.code', { code: till.device.code })} · {till.me?.user.fullName}
          </div>
        </div>
      </div>
      <button type="button" className={`sync-pill sync-${state} level-${level}`} onClick={onOpenSync} aria-label={t('sync.panel')}>
        <span className="dot" />
        <span>{t(`sync.${state}` as MessageKey)}</span>
        <span className="muted">·</span>
        <span>{till.sync.pending ? t('sync.pending', { n: till.sync.pending }) : t('sync.allSynced')}</span>
        {till.sync.lastSyncAt && <span className="muted small">{t('sync.last', { time: time(till.sync.lastSyncAt) })}</span>}
      </button>
      <div className="topbar-end">
        <LangToggle />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void till.signOut()}>
          {t('common.signOut')}
        </button>
      </div>
    </header>
  );
}

export function SyncPanel({ onClose }: { onClose: () => void }) {
  const till = useTill();
  const { t, dateTime } = useI18n();
  const rejected = useLiveQuery(() => db.rejected.count(), []);
  const oldest = useLiveQuery(() => db.outbox.orderBy('seq').first(), []);
  const [printer, setPrinter] = useState<string | null>(hasPrinter() ? printerName() : null);
  const [printError, setPrintError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasPrinter()) void restorePrinter().then(setPrinter);
  }, []);

  async function testPrint() {
    if (!till.settings || !till.device || !till.me) return;
    const doc = buildReceipt(
      {
        tenantName: till.me.tenant.name,
        branch: till.device.location,
        receiptNo: `${till.device.code}-TEST`,
        kind: 'sale',
        occurredAt: new Date().toISOString(),
        cashierName: till.me.user.fullName,
        currency: till.device.location.currency,
        lines: [],
        subtotal: '0',
        discountTotal: '0',
        total: '0',
        payments: [],
      },
      till.settings,
      document.documentElement.lang === 'en' ? 'en' : 'ar',
    );
    try {
      await printReceipt(doc);
    } catch (err) {
      setPrintError(String(err));
    }
  }

  const level = till.offline?.level ?? 'ok';
  return (
    <div className="modal-backdrop" role="dialog" aria-label={t('sync.panel')}>
      <div className="modal">
        <header className="modal-head">
          <h2>{t('sync.panel')}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <dl className="summary">
          <dt>{t('till.code', { code: '' })}</dt>
          <dd className="mono">{till.device?.code}</dd>
          <dt>{t('sync.panel')}</dt>
          <dd>
            <span className={`badge badge-${level}`}>{t(`sync.level.${level}` as MessageKey)}</span>
          </dd>
          <dt>{t('sync.pending', { n: '' }).trim()}</dt>
          <dd>
            {till.sync.pending}
            {oldest && <span className="muted small"> · {dateTime(oldest.occurredAt)}</span>}
          </dd>
          <dt>{t('sync.last', { time: '' }).trim()}</dt>
          <dd>{till.sync.lastSyncAt ? dateTime(till.sync.lastSyncAt) : t('sync.never')}</dd>
          {till.offline && level !== 'locked' && (
            <>
              <dt>{t('sync.level.locked')}</dt>
              <dd>{dateTime(till.offline.lockAt)}</dd>
            </>
          )}
        </dl>
        {!!rejected && <p className="error-text">{t('sync.rejected', { n: rejected })}</p>}
        {till.sync.lastError && <p className="muted small">{till.sync.lastError}</p>}
        <button type="button" className="btn btn-primary btn-block" disabled={till.sync.phase === 'syncing'} onClick={() => void till.syncNow()}>
          {till.sync.phase === 'syncing' ? t('sync.syncing') : t('sync.now')}
        </button>

        <h3>{t('printer.title')}</h3>
        <p className="muted small">
          {!webUsbSupported() ? t('printer.unsupported') : printer ? t('printer.connected', { name: printer }) : t('printer.none')}
        </p>
        {printError && <p className="error-text small">{t('printer.failed', { error: printError })}</p>}
        <div className="row">
          {webUsbSupported() && (
            <button type="button" className="btn" onClick={() => void pairPrinter().then(setPrinter, (e: unknown) => setPrintError(String(e)))}>
              {t('printer.connect')}
            </button>
          )}
          <button type="button" className="btn" onClick={() => void testPrint()}>
            {t('printer.test')}
          </button>
          {printer && (
            <button type="button" className="btn" onClick={() => void openDrawer().catch((e: unknown) => setPrintError(String(e)))}>
              {t('printer.drawer')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
