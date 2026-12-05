import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  offlineStatus,
  summariseShift,
  type AuthTokens,
  type LoginInput,
  type MeResponse,
  type OfflineStatus,
  type PermissionCode,
  type PosCatalogDelta,
  type PosDeviceDto,
  type ReceiptData,
  type SaleInput,
  type ShiftSummary,
  type SyncRequest,
  type SyncResponse,
  type TenantSettings,
} from '@mbr/shared';
import { api, ApiError, isNetworkError, session } from './lib/api';
import { applyCatalogDelta, db, dexieSyncStore, meta, resetTill, type LocalSale, type LocalShift } from './lib/db';
import { SyncEngine, type SyncState } from './sync/engine';

export const APP_VERSION = '0.2.0';
const SYNC_INTERVAL_MS = 30_000;

type Boot = 'loading' | 'login' | 'setup' | 'ready';

interface Till {
  boot: Boot;
  me: MeResponse | null;
  device: PosDeviceDto | null;
  settings: TenantSettings | null;
  shift: LocalShift | null;
  /** Result of the shift closed on this till during this session (shown on the open-shift screen). */
  lastClose: ShiftSummary | null;
  sync: SyncState;
  offline: OfflineStatus | null;
  online: boolean;
  can: (p: PermissionCode) => boolean;
  login: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
  registerDevice: (locationId: string, name: string) => Promise<void>;
  syncNow: () => Promise<void>;
  openShift: (openingFloat: string) => Promise<void>;
  nextReceiptNo: () => Promise<string>;
  recordSale: (sale: SaleInput, receipt: ReceiptData) => Promise<void>;
  shiftSummary: (countedCash: string | null) => Promise<ShiftSummary & { salesCount: number }>;
  closeShift: (countedCash: string, note: string | null) => Promise<ShiftSummary>;
}

const Ctx = createContext<Till | null>(null);
const EMPTY_SYNC: SyncState = { phase: 'idle', pending: 0, rejected: 0, lastSyncAt: null, lastError: null, device: null };

const transport = { push: (req: SyncRequest) => api.post<SyncResponse>('/pos/sync', req) };

export function TillProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<Boot>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [device, setDevice] = useState<PosDeviceDto | null>(null);
  const [settings, setSettings] = useState<TenantSettings | null>(null);
  const [shift, setShift] = useState<LocalShift | null>(null);
  const [lastClose, setLastClose] = useState<ShiftSummary | null>(null);
  const [sync, setSync] = useState<SyncState>(EMPTY_SYNC);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [now, setNow] = useState(() => new Date());
  const engine = useRef<SyncEngine | null>(null);

  const startEngine = useCallback(async (d: PosDeviceDto) => {
    const e = new SyncEngine(dexieSyncStore, transport, { deviceId: d.id, appVersion: APP_VERSION, isNetworkError });
    await e.init();
    e.subscribe((s) => {
      setSync(s);
      if (s.device) {
        setDevice(s.device);
        void meta.set('device', s.device);
      }
      if (s.phase === 'idle') setOnline(true);
      if (s.phase === 'offline') setOnline(false);
    });
    engine.current = e;
  }, []);

  const pullCatalog = useCallback(async (d: PosDeviceDto) => {
    const since = await meta.get('catalogCursor');
    const delta = await api.get<PosCatalogDelta>(`/pos/devices/${d.id}/catalog${since ? `?since=${encodeURIComponent(since)}` : ''}`);
    await applyCatalogDelta(delta.items, delta.full, delta.cursor);
  }, []);

  /** Push the outbox, then pull catalogue and settings changes. */
  const syncNow = useCallback(async () => {
    const e = engine.current;
    const d = (await meta.get('device')) ?? null;
    if (!e || !d) return;
    const state = await e.flush();
    if (state.phase !== 'idle') return;
    try {
      await pullCatalog(d);
      const s = await api.get<TenantSettings>('/settings');
      setSettings(s);
      await meta.set('settings', s);
    } catch (err) {
      if (!isNetworkError(err)) console.warn('catalogue refresh failed', err);
    }
  }, [pullCatalog]);

  // Boot from IndexedDB: a till that restarts offline goes straight back to selling.
  useEffect(() => {
    void (async () => {
      const [m, d, s, sh, token] = await Promise.all([
        meta.get('me'),
        meta.get('device'),
        meta.get('settings'),
        meta.get('shift'),
        meta.get('refreshToken'),
      ]);
      setMe(m);
      setDevice(d);
      setSettings(s);
      setShift(sh);
      if (d) await startEngine(d);
      setBoot(!m || !token ? 'login' : d ? 'ready' : 'setup');
    })();
    session.onLost(() => {
      setMe(null);
      setBoot('login');
    });
  }, [startEngine]);

  // Background sync: on a timer, when the browser regains network, and at start.
  useEffect(() => {
    if (boot !== 'ready') return;
    void syncNow();
    const timer = setInterval(() => void syncNow(), SYNC_INTERVAL_MS);
    const goOnline = () => {
      setOnline(true);
      void syncNow();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [boot, syncNow]);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  const login = useCallback(
    async (input: LoginInput) => {
      const tokens = await api.post<AuthTokens>('/auth/login', input);
      await session.set(tokens);
      const [m, s] = await Promise.all([api.get<MeResponse>('/auth/me'), api.get<TenantSettings>('/settings')]);
      let device = await meta.get('device');
      if (device) {
        // The registered till must still exist for this company and be in the cashier's scope.
        try {
          device = await api.get<PosDeviceDto>(`/pos/devices/${device.id}`);
          await meta.set('device', device);
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 404) throw err;
          if ((await db.outbox.count()) > 0) throw err; // never discard unsynced sales
          await resetTill();
          await session.set(tokens);
          device = null;
          engine.current = null;
        }
      }
      await Promise.all([meta.set('me', m), meta.set('settings', s)]);
      setMe(m);
      setSettings(s);
      setDevice(device);
      if (device) {
        if (!engine.current) await startEngine(device);
        setBoot('ready');
      } else setBoot('setup');
    },
    [startEngine],
  );

  const signOut = useCallback(async () => {
    // The outbox, catalogue and till registration stay: the next cashier continues.
    await session.clear();
    await meta.set('me', null);
    setMe(null);
    setBoot('login');
  }, []);

  const registerDevice = useCallback(
    async (locationId: string, name: string) => {
      const d = await api.post<PosDeviceDto>('/pos/devices', { id: crypto.randomUUID(), locationId, name, appVersion: APP_VERSION });
      await meta.set('device', d);
      await meta.set('lastSyncAt', d.lastSyncAt);
      await meta.set('catalogCursor', null);
      await pullCatalog(d);
      setDevice(d);
      await startEngine(d);
      setBoot('ready');
    },
    [pullCatalog, startEngine],
  );

  const can = useCallback(
    (p: PermissionCode) => {
      if (!me || !device) return false;
      return me.grants.some((g) => g.permission === p && (g.locations === 'all' || g.locations.includes(device.location.id)));
    },
    [me, device],
  );

  const openShift = useCallback(
    async (openingFloat: string) => {
      if (!me || !engine.current) return;
      const s: LocalShift = { id: crypto.randomUUID(), cashierId: me.user.id, openedAt: new Date().toISOString(), openingFloat };
      const e = engine.current;
      await db.transaction('rw', db.outbox, db.meta, async () => {
        await e.enqueue('shift.open', { shiftId: s.id, cashierId: s.cashierId, openingFloat }, new Date(s.openedAt));
        await meta.set('shift', s);
      });
      setShift(s);
      setLastClose(null);
      void syncNow();
    },
    [me, syncNow],
  );

  const nextReceiptNo = useCallback(async () => {
    const n = await meta.next('receiptSeq');
    return `${device?.code ?? 'TILL'}-${String(n).padStart(5, '0')}`;
  }, [device]);

  /**
   * One local transaction: queue the event, keep the sale for receipts and
   * returns, and update the cached stock - so the screen, the outbox and the
   * catalogue can never disagree after a crash.
   */
  const recordSale = useCallback(
    async (sale: SaleInput, receipt: ReceiptData) => {
      const e = engine.current;
      if (!e) throw new Error('Till not ready');
      const occurredAt = receipt.occurredAt;
      const local: LocalSale = {
        id: sale.id,
        receiptNo: sale.receiptNo,
        kind: sale.kind,
        shiftId: sale.shiftId,
        occurredAt,
        total: receipt.total,
        payments: sale.payments.map((p) => ({ method: p.method, amount: p.amount })),
        lines: sale.lines.map((l) => ({
          id: l.id,
          variantId: l.variantId,
          qty: l.qty,
          unitPrice: l.unitPrice,
          discountPct: l.discountPct,
          returnedQty: 0,
        })),
        receipt,
      };
      await db.transaction('rw', [db.outbox, db.meta, db.sales, db.catalog], async () => {
        await e.enqueue('sale.record', { sale }, new Date(occurredAt));
        await db.sales.add(local);
        for (const l of sale.lines) {
          const item = await db.catalog.get(l.variantId);
          if (item) await db.catalog.update(l.variantId, { onHand: item.onHand - l.qty });
        }
        if (sale.originalSaleId) {
          const original = await db.sales.get(sale.originalSaleId);
          if (original) {
            for (const l of sale.lines) {
              const ol = original.lines.find((x) => x.id === l.originalLineId);
              if (ol && l.qty < 0) ol.returnedQty += -l.qty;
            }
            await db.sales.put(original);
          }
        }
      });
      void syncNow();
    },
    [syncNow],
  );

  const shiftSummary = useCallback(
    async (countedCash: string | null) => {
      if (!shift || !device) throw new Error('No open shift');
      const sales = await db.sales.where('shiftId').equals(shift.id).toArray();
      return {
        ...summariseShift(
          shift.openingFloat,
          sales.flatMap((s) => s.payments),
          countedCash,
          device.location.currency,
        ),
        salesCount: sales.length,
      };
    },
    [shift, device],
  );

  const closeShift = useCallback(
    async (countedCash: string, note: string | null) => {
      const e = engine.current;
      if (!shift || !me || !e) throw new Error('No open shift');
      const summary = await shiftSummary(countedCash);
      await db.transaction('rw', db.outbox, db.meta, async () => {
        await e.enqueue('shift.close', { shiftId: shift.id, cashierId: me.user.id, countedCash, note });
        await meta.set('shift', null);
      });
      setLastClose(summary);
      setShift(null);
      void syncNow();
      return summary;
    },
    [shift, me, shiftSummary, syncNow],
  );

  const offline = useMemo(
    () => (settings ? offlineStatus(sync.lastSyncAt ?? device?.lastSyncAt ?? null, now, settings.offline) : null),
    [settings, sync.lastSyncAt, device, now],
  );

  const value = useMemo<Till>(
    () => ({
      boot,
      me,
      device,
      settings,
      shift,
      lastClose,
      sync,
      offline,
      online,
      can,
      login,
      signOut,
      registerDevice,
      syncNow,
      openShift,
      nextReceiptNo,
      recordSale,
      shiftSummary,
      closeShift,
    }),
    [
      boot,
      me,
      device,
      settings,
      shift,
      lastClose,
      sync,
      offline,
      online,
      can,
      login,
      signOut,
      registerDevice,
      syncNow,
      openShift,
      nextReceiptNo,
      recordSale,
      shiftSummary,
      closeShift,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTill(): Till {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useTill outside TillProvider');
  return ctx;
}
