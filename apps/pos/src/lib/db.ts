import Dexie, { type EntityTable } from 'dexie';
import type { MeResponse, PosCatalogItem, PosDeviceDto, ReceiptData, TenantSettings } from '@mbr/shared';
import type { OutboxEvent, RejectedEvent, SyncStore } from '../sync/engine';

/**
 * Everything the till needs to keep trading with no network lives here
 * (IndexedDB via Dexie): the branch catalogue with prices and stock, the
 * outbox, this till's own recent sales (receipts, returns of offline sales,
 * shift totals) and the cached session.
 */

export interface LocalSale {
  id: string;
  receiptNo: string;
  kind: 'sale' | 'return' | 'exchange';
  shiftId: string;
  occurredAt: string;
  total: string;
  payments: { method: 'cash' | 'card' | 'ewallet'; amount: string }[];
  /** Per-line data for returns of offline sales; returnedQty is updated locally. */
  lines: { id: string; variantId: string; qty: number; unitPrice: string; discountPct: number; returnedQty: number }[];
  receipt: ReceiptData;
}

export interface LocalShift {
  id: string;
  cashierId: string;
  openedAt: string;
  openingFloat: string;
}

export interface TillMeta {
  device: PosDeviceDto | null;
  me: MeResponse | null;
  refreshToken: string | null;
  settings: TenantSettings | null;
  catalogCursor: string | null;
  lastSyncAt: string | null;
  shift: LocalShift | null;
  receiptSeq: number;
  eventSeq: number;
  printer: { vendorId: number; productId: number } | null;
}

interface MetaRow {
  key: keyof TillMeta;
  value: unknown;
}

class TillDb extends Dexie {
  catalog!: EntityTable<PosCatalogItem, 'variantId'>;
  outbox!: EntityTable<OutboxEvent, 'id'>;
  rejected!: EntityTable<RejectedEvent, 'id'>;
  sales!: EntityTable<LocalSale, 'id'>;
  meta!: EntityTable<MetaRow, 'key'>;

  constructor() {
    super('furoo-pos');
    this.version(1).stores({
      catalog: 'variantId, &barcode, sku, productCode',
      outbox: 'id, &seq',
      rejected: 'id, seq',
      sales: 'id, &receiptNo, shiftId, occurredAt',
      meta: 'key',
    });
  }
}

export const db = new TillDb();

export const meta = {
  async get<K extends keyof TillMeta>(key: K): Promise<TillMeta[K] | null> {
    return ((await db.meta.get(key))?.value as TillMeta[K] | undefined) ?? null;
  },
  async set<K extends keyof TillMeta>(key: K, value: TillMeta[K]): Promise<void> {
    await db.meta.put({ key, value });
  },
  /** Atomically increments a counter (receipt or event sequence). */
  async next(key: 'receiptSeq' | 'eventSeq'): Promise<number> {
    return db.transaction('rw', db.meta, async () => {
      const n = (((await db.meta.get(key))?.value as number | undefined) ?? 0) + 1;
      await db.meta.put({ key, value: n });
      return n;
    });
  },
};

/** Replaces cached rows with a catalogue delta from the server. */
export async function applyCatalogDelta(items: PosCatalogItem[], full: boolean, cursor: string): Promise<void> {
  await db.transaction('rw', db.catalog, db.meta, async () => {
    if (full) await db.catalog.clear();
    if (items.length) await db.catalog.bulkPut(items);
    await db.meta.put({ key: 'catalogCursor', value: cursor });
  });
}

/** Wipes everything for this till (sign-out of the device / re-registration). */
export async function resetTill(): Promise<void> {
  await db.delete();
  await db.open();
}

export const dexieSyncStore: SyncStore = {
  nextSeq: () => meta.next('eventSeq'),
  add: async (ev) => {
    await db.outbox.add(ev);
  },
  peek: (limit) => db.outbox.orderBy('seq').limit(limit).toArray(),
  count: () => db.outbox.count(),
  remove: async (ids) => {
    await db.outbox.bulkDelete(ids);
  },
  update: async (events) => {
    await db.outbox.bulkPut(events);
  },
  reject: async (events) => {
    await db.rejected.bulkPut(events);
  },
  getLastSyncAt: () => meta.get('lastSyncAt'),
  setLastSyncAt: (iso) => meta.set('lastSyncAt', iso),
};
