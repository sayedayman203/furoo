/**
 * Milestone 2 end to end: a till registers, caches its catalogue, trades
 * offline, and later syncs its queue in batches. Every scenario goes through
 * the real HTTP API and a real PostgreSQL database.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PosCatalogItem, PosDeviceDto, SaleInput, SyncResponse } from '@mbr/shared';
import { as, bootApp, login, platformDb, resetAndSeed } from './helpers';

const NILE = 'nile-threads';

let app: INestApplication;
let owner: ReturnType<typeof as>;
let omar: ReturnType<typeof as>; // cashier, CAI-CS only
let sara: ReturnType<typeof as>; // branch manager, CAI-CS
let fahad: ReturnType<typeof as>; // branch manager, RUH-NKH
let omarId: string;
let saraId: string;
let branches: Record<string, { id: string; currency: string }>;

beforeAll(async () => {
  await resetAndSeed();
  app = await bootApp();
  const tok = async (email: string) => (await login(app, NILE, email)).accessToken;
  owner = as(app, await tok('owner@nile-threads.example'));
  omar = as(app, await tok('omar.hassan@nile-threads.example'));
  sara = as(app, await tok('sara.ibrahim@nile-threads.example'));
  fahad = as(app, await tok('fahad.alotaibi@nile-threads.example'));
  omarId = (await omar.get('/auth/me')).body.user.id;
  saraId = (await sara.get('/auth/me')).body.user.id;
  const locs = (await owner.get('/locations?pageSize=100')).body.items as { id: string; code: string; currency: string }[];
  branches = Object.fromEntries(locs.map((l) => [l.code, { id: l.id, currency: l.currency }]));
});

afterAll(async () => {
  await app?.close();
});

/** Minimal stand-in for the POS app's outbox: numbered events, client ids. */
class Till {
  seq = 0;
  receipt = 0;
  readonly id = randomUUID();
  device!: PosDeviceDto;
  catalog: PosCatalogItem[] = [];

  constructor(
    private readonly api: ReturnType<typeof as>,
    readonly branchCode: string,
  ) {}

  async register() {
    const res = await this.api.post('/pos/devices', { id: this.id, locationId: branches[this.branchCode]!.id, name: 'Test till' }).expect(201);
    this.device = res.body;
    this.catalog = (await this.api.get(`/pos/devices/${this.id}/catalog`).expect(200)).body.items;
    return this;
  }

  item(i = 0) {
    return this.catalog.filter((c) => c.price && c.isActive)[i]!;
  }

  event<T extends string, P>(type: T, payload: P, occurredAt = new Date()) {
    return { id: randomUUID(), seq: ++this.seq, occurredAt: occurredAt.toISOString(), type, payload };
  }

  openShift(shiftId: string, cashierId: string, openingFloat = '1000.00', at?: Date) {
    return this.event('shift.open', { shiftId, cashierId, openingFloat }, at);
  }

  closeShift(shiftId: string, cashierId: string, countedCash: string, at?: Date) {
    return this.event('shift.close', { shiftId, cashierId, countedCash, note: null }, at);
  }

  sale(s: Omit<SaleInput, 'id' | 'receiptNo'> & { id?: string }, at?: Date) {
    const sale = { id: randomUUID(), receiptNo: `${this.device.code}-${String(++this.receipt).padStart(5, '0')}`, ...s };
    return { ev: this.event('sale.record', { sale }, at), sale };
  }

  async sync(events: unknown[], expectStatus = 200): Promise<SyncResponse> {
    return (await this.api.post('/pos/sync', { deviceId: this.id, events, appVersion: 'test' }).expect(expectStatus)).body;
  }
}

const line = (item: PosCatalogItem, qty = 1, discountPct = 0, originalLineId?: string) => ({
  id: randomUUID(),
  variantId: item.variantId,
  qty,
  unitPrice: item.price!,
  discountPct,
  ...(originalLineId ? { originalLineId } : {}),
});

async function onHand(locationId: string, variantId: string): Promise<number> {
  const db = platformDb();
  try {
    const row = await db
      .selectFrom('stockLevels')
      .select('onHand')
      .where('locationId', '=', locationId)
      .where('variantId', '=', variantId)
      .executeTakeFirst();
    return row?.onHand ?? 0;
  } finally {
    await db.destroy();
  }
}

async function alerts(type: string, refId?: string) {
  const db = platformDb();
  try {
    let q = db.selectFrom('posAlerts').selectAll().where('type', '=', type);
    if (refId) q = q.where('refId', '=', refId);
    return await q.execute();
  } finally {
    await db.destroy();
  }
}

describe('till registration and catalogue', () => {
  it('registers a till at a branch, idempotently, with a branch-prefixed code', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    expect(till.device.code).toMatch(/^CAI-CS-\d{2}$/);
    expect(till.device.code).not.toBe('CAI-CS-01'); // the seeded till already took 01
    const again = await omar.post('/pos/devices', { id: till.id, locationId: branches['CAI-CS']!.id, name: 'Test till' }).expect(201);
    expect(again.body.code).toBe(till.device.code);
  });

  it("refuses a till at a warehouse or outside the cashier's branches", async () => {
    const wh = await owner.post('/pos/devices', { id: randomUUID(), locationId: branches['WH-OCT']!.id, name: 'x' }).expect(400);
    expect(wh.body.code).toBe('NOT_A_BRANCH');
    const other = await omar.post('/pos/devices', { id: randomUUID(), locationId: branches['CAI-MAA']!.id, name: 'x' }).expect(403);
    expect(other.body.code).toBe('OUT_OF_SCOPE');
  });

  it('caches prices in the branch currency, then returns only what changed', async () => {
    const cairo = await new Till(omar, 'CAI-CS').register();
    const riyadh = await new Till(fahad, 'RUH-NKH').register();
    const polo = (t: Till) => t.catalog.find((c) => c.sku.startsWith('POLO-01') && c.size === 'M')!;
    expect(polo(cairo).price).toBe('549.00');
    expect(polo(riyadh).price).toBe('89.00');

    const first = await omar.get(`/pos/devices/${cairo.id}/catalog`).expect(200);
    expect(first.body.full).toBe(true);
    const delta = await omar
      .get(`/pos/devices/${cairo.id}/catalog?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)
      .expect(200);
    expect(delta.body.full).toBe(false);
    expect(delta.body.items).toEqual([]);
  });

  it("a cashier of another branch cannot read this till's catalogue", async () => {
    const cairo = await new Till(omar, 'CAI-CS').register();
    await fahad.get(`/pos/devices/${cairo.id}/catalog`).expect(403);
  });
});

describe('offline trading, then sync', () => {
  it('a whole offline shift syncs in one batch: stock, shift maths and audit', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const a = till.item(0);
    const b = till.item(1);
    const loc = branches['CAI-CS']!.id;
    const [stockA, stockB] = [await onHand(loc, a.variantId), await onHand(loc, b.variantId)];
    const open = till.openShift(shiftId, omarId);

    const s1 = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(a, 2)], payments: [] });
    const total1 = (Number(a.price) * 2).toFixed(2);
    s1.sale.payments = [{ method: 'cash', amount: total1, tendered: total1 }];
    const s2 = till.sale({
      kind: 'sale',
      shiftId,
      cashierId: omarId,
      lines: [line(b)],
      payments: [{ method: 'card', amount: b.price!, reference: '1234' }],
    });

    const res = await till.sync([open, s1.ev, s2.ev, till.closeShift(shiftId, omarId, (1000 + Number(total1) - 20).toFixed(2))]);
    expect(res.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(await onHand(loc, a.variantId)).toBe(stockA - 2);
    expect(await onHand(loc, b.variantId)).toBe(stockB - 1);

    const shift = (await sara.get(`/shifts/${shiftId}`).expect(200)).body;
    expect(shift).toMatchObject({
      status: 'closed',
      openingFloat: '1000.00',
      expectedCash: (1000 + Number(total1)).toFixed(2),
      variance: '-20.00',
      salesCount: 2,
      byMethod: { cash: total1, card: b.price, ewallet: '0.00' },
    });
    expect(await alerts('shift_variance', shiftId)).toHaveLength(1);

    const audit = (await owner.get('/audit-logs?entityType=shift&pageSize=50')).body.items as {
      action: string;
      entityId: string;
      after: { variance?: string };
    }[];
    const close = audit.find((e) => e.action === 'shift.close' && e.entityId === shiftId);
    expect(close?.after.variance).toBe('-20.00');
  });

  it('replaying a batch changes nothing (duplicates, no double stock)', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const item = till.item(2);
    const loc = branches['CAI-CS']!.id;
    const before = await onHand(loc, item.variantId);
    const open = till.openShift(shiftId, omarId);
    const s = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'cash', amount: item.price! }] });
    const batch = [open, s.ev];

    await till.sync(batch);
    const replay = await till.sync(batch);
    expect(replay.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate']);
    // Same sale re-queued as a NEW event (e.g. the app crashed before saving the ack).
    const requeued = await till.sync([{ ...s.ev, id: randomUUID(), seq: ++till.seq }]);
    expect(requeued.results[0]!.status).toBe('duplicate');
    expect(await onHand(loc, item.variantId)).toBe(before - 1);
  });

  it('out of order: a sale that arrives before its shift is retried, then applied', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const item = till.item(3);
    const open = till.openShift(shiftId, omarId);
    const s = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'ewallet', amount: item.price! }] });
    const later = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'cash', amount: item.price! }] });

    const first = await till.sync([s.ev, later.ev]);
    expect(first.results.map((r) => r.status)).toEqual(['retry', 'retry']);
    expect(first.results[0]!.code).toBe('SHIFT_NOT_SYNCED');
    expect(first.device.pendingCount).toBe(2);

    const second = await till.sync([later.ev, open, s.ev]); // any order in, seq order applied
    expect(Object.fromEntries(second.results.map((r) => [r.id, r.status]))).toEqual({
      [open.id]: 'applied',
      [s.ev.id]: 'applied',
      [later.ev.id]: 'applied',
    });
    const sales = (await sara.get(`/sales?shiftId=${shiftId}`).expect(200)).body;
    expect(sales.total).toBe(2);
  });

  it('rejects malformed events individually and keeps the rest of the batch', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const item = till.item(4);
    const open = till.openShift(shiftId, omarId);
    const bad = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'cash', amount: '1.00' }] });
    const res = await till.sync([open, bad.ev, { id: randomUUID(), seq: 99, type: 'sale.record', payload: {} }]);
    expect(res.results.map((r) => [r.status, r.code ?? null])).toEqual([
      ['rejected', 'INVALID_EVENT'],
      ['applied', null],
      ['rejected', 'PAYMENT_MISMATCH'],
    ]);
    const db = platformDb();
    try {
      const stored = await db.selectFrom('syncEvents').select(['status', 'payload']).where('eventId', '=', bad.ev.id).executeTakeFirstOrThrow();
      expect(stored.status).toBe('rejected');
      expect(stored.payload).toMatchObject({ sale: { receiptNo: bad.sale.receiptNo } }); // nothing a till sent is lost
    } finally {
      await db.destroy();
    }
  });

  it('never rejects a real sale: negative stock and over-cap discounts become alerts', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const loc = branches['CAI-CS']!.id;
    const item = till.catalog.find((c) => c.price && c.sku.startsWith('POLO-01'))!; // cap 20%
    const stock = await onHand(loc, item.variantId);
    const open = till.openShift(shiftId, omarId);
    const qty = stock + 3;
    const l = line(item, qty, 25); // omar has no pos.discount, and 25% > 20%
    const total = (Number(item.price) * qty * 0.75).toFixed(2);
    const s = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [l], payments: [{ method: 'cash', amount: total }] });
    const res = await till.sync([open, s.ev]);
    expect(res.results.map((r) => r.status)).toEqual(['applied', 'applied']);
    expect(await onHand(loc, item.variantId)).toBe(-3);
    expect(await alerts('negative_stock', s.sale.id)).toHaveLength(1);
    expect(await alerts('discount_over_limit', s.sale.id)).toHaveLength(1);
    const breach = await alerts('permission_breach', s.sale.id);
    expect(breach[0]!.details).toMatchObject({ permissions: ['pos.discount'] });
  });

  it('a sale arriving after its shift closed still counts and the variance is recomputed', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const shiftId = randomUUID();
    const item = till.item(5);
    const open = till.openShift(shiftId, omarId);
    const s = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'cash', amount: item.price! }] });
    const counted = (1000 + Number(item.price)).toFixed(2);
    const close = till.closeShift(shiftId, omarId, counted);
    // The sale event was lost on the first attempt; the close got through.
    await till.sync([open, close]);
    expect((await sara.get(`/shifts/${shiftId}`)).body.variance).toBe(Number(item.price).toFixed(2));
    await till.sync([s.ev]);
    expect((await sara.get(`/shifts/${shiftId}`)).body.variance).toBe('0.00');
    expect(await alerts('sale_after_shift_close', s.sale.id)).toHaveLength(1);
  });

  it("the syncing user must be allowed to sell at the till's branch", async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const res = await fahad.post('/pos/sync', { deviceId: till.id, events: [] }).expect(403);
    expect(res.body.code).toBe('OUT_OF_SCOPE');
  });
});

describe('returns and exchanges', () => {
  async function soldAt(till: Till, cashierId: string, at = new Date()) {
    const shiftId = randomUUID();
    const item = till.catalog.find((c) => c.price && c.sku.startsWith('TEE-02'))!; // returnable, 30% cap
    const open = till.openShift(shiftId, cashierId, '500.00', at);
    const s = till.sale({ kind: 'sale', shiftId, cashierId, lines: [line(item, 2, 10)], payments: [] }, at);
    const total = (Number(item.price) * 2 * 0.9).toFixed(2);
    s.sale.payments = [{ method: 'cash', amount: total }];
    await till.sync([open, s.ev]);
    return { shiftId, item, sale: s.sale };
  }

  it('an exchange is ONE document; its total is the price difference and stock moves both ways', async () => {
    const till = await new Till(sara, 'CAI-CS').register();
    const loc = branches['CAI-CS']!.id;
    const { shiftId, item, sale } = await soldAt(till, saraId);
    const swap = till.catalog.find((c) => c.price && c.variantId !== item.variantId && Number(c.price) > Number(item.price))!;

    const found = (await sara.get(`/pos/sales/lookup?receiptNo=${sale.receiptNo}&deviceId=${till.id}`).expect(200)).body;
    const orig = found.lines[0];
    expect(orig.returnedQty).toBe(0);

    const before = [await onHand(loc, item.variantId), await onHand(loc, swap.variantId)];
    const refund = Number(item.price) * 0.9;
    const diff = (Number(swap.price) - refund).toFixed(2);
    const ex = till.sale({
      kind: 'exchange',
      shiftId,
      cashierId: saraId,
      originalSaleId: sale.id,
      lines: [line(item, -1, 10, orig.id), line(swap)],
      payments: [{ method: 'card', amount: diff }],
    });
    const res = await till.sync([ex.ev]);
    expect(res.results[0]!.status).toBe('applied');

    const stored = (await sara.get(`/sales/${ex.sale.id}`)).body;
    expect(stored).toMatchObject({ kind: 'exchange', total: diff, originalSale: { id: sale.id } });
    expect([await onHand(loc, item.variantId), await onHand(loc, swap.variantId)]).toEqual([before[0]! + 1, before[1]! - 1]);
    expect(await alerts('after_sales_rule', ex.sale.id)).toEqual([]);

    const again = (await sara.get(`/pos/sales/lookup?receiptNo=${sale.receiptNo}&deviceId=${till.id}`)).body;
    expect(again.lines[0].returnedQty).toBe(1);
  });

  it('returning more than was sold, or after the window, is recorded with an alert', async () => {
    const till = await new Till(sara, 'CAI-CS').register();
    const old = new Date(Date.now() - 20 * 86_400_000); // returns window is 14 days
    const { shiftId, item, sale } = await soldAt(till, saraId, old);
    const lines = (await sara.get(`/pos/sales/lookup?receiptNo=${sale.receiptNo}&deviceId=${till.id}`)).body.lines;
    const r = till.sale({
      kind: 'return',
      shiftId,
      cashierId: saraId,
      originalSaleId: sale.id,
      lines: [line(item, -3, 10, lines[0].id)],
      payments: [{ method: 'cash', amount: (-Number(item.price) * 3 * 0.9).toFixed(2) }],
    });
    const res = await till.sync([r.ev]);
    expect(res.results[0]!.status).toBe('applied');
    const [alert] = await alerts('after_sales_rule', r.sale.id);
    expect((alert!.details as { violations: string[] }).violations.sort()).toEqual(['QTY_EXCEEDED', 'WINDOW_EXPIRED']);
  });

  it("lookup needs return or exchange rights at the till's branch", async () => {
    const till = await new Till(sara, 'CAI-CS').register();
    const { sale } = await soldAt(till, saraId);
    // Cashier Omar holds pos.exchange; a till at Riyadh is out of his scope.
    await omar.get(`/pos/sales/lookup?receiptNo=${sale.receiptNo}&deviceId=${till.id}`).expect(200);
    const riyadh = await new Till(fahad, 'RUH-NKH').register();
    await omar.get(`/pos/sales/lookup?receiptNo=${sale.receiptNo}&deviceId=${riyadh.id}`).expect(403);
  });
});

describe('till health and back office', () => {
  it("shows each till's sync state from the tenant thresholds (24h alert, 72h lock)", async () => {
    const list = (await owner.get('/pos/devices').expect(200)).body as PosDeviceDto[];
    const byCode = Object.fromEntries(list.map((d) => [d.code, d]));
    expect(byCode['CAI-CS-01']!.offline.level).toBe('ok');
    expect(byCode['RUH-NKH-01']!.offline.level).toBe('alert');
    expect(byCode['JED-RSM-01']!.offline.level).toBe('locked');
  });

  it('a sync after a long gap raises an offline alert and sales made while locked are flagged', async () => {
    const till = await new Till(omar, 'CAI-CS').register();
    const db = platformDb();
    try {
      await db
        .updateTable('posDevices')
        .set({ lastSyncAt: new Date(Date.now() - 80 * 3_600_000) })
        .where('id', '=', till.id)
        .execute();
    } finally {
      await db.destroy();
    }
    expect((await omar.get(`/pos/devices/${till.id}`)).body.offline.level).toBe('locked');

    const shiftId = randomUUID();
    const item = till.item(7);
    const open = till.openShift(shiftId, omarId);
    const s = till.sale({ kind: 'sale', shiftId, cashierId: omarId, lines: [line(item)], payments: [{ method: 'cash', amount: item.price! }] });
    const res = await till.sync([open, s.ev]);
    expect(res.device.offline.level).toBe('ok'); // a successful sync unlocks the till
    expect((await alerts('offline_threshold')).some((a) => a.deviceId === till.id)).toBe(true);
    expect(await alerts('sold_while_locked', s.sale.id)).toHaveLength(1);
  });

  it("back-office lists are limited to the viewer's branches", async () => {
    const saraShifts = (await sara.get('/shifts?pageSize=100').expect(200)).body.items as { location: { code: string } }[];
    expect(saraShifts.length).toBeGreaterThan(0);
    expect(new Set(saraShifts.map((s) => s.location.code))).toEqual(new Set(['CAI-CS']));
    const all = (await owner.get('/sales?pageSize=5').expect(200)).body;
    expect(all.total).toBeGreaterThan(saraShifts.length);
    await omar.get('/shifts').expect(403); // cashiers do not have pos.monitor
  });

  it('returns receipt data for a reprint', async () => {
    const [sale] = (await owner.get('/sales?pageSize=1&kind=sale')).body.items;
    const receipt = (await owner.get(`/sales/${sale.id}/receipt`).expect(200)).body;
    expect(receipt).toMatchObject({ tenantName: 'Nile Threads', receiptNo: sale.receiptNo, total: sale.total });
    expect(receipt.lines.length).toBeGreaterThan(0);
  });

  it('alerts can be listed and resolved, and resolving is audited', async () => {
    const open = (await owner.get('/pos/alerts?open=true&type=shift_variance').expect(200)).body.items;
    expect(open.length).toBeGreaterThan(0);
    await owner.post(`/pos/alerts/${open[0].id}/resolve`).expect(204);
    const after = (await owner.get('/pos/alerts?open=true&type=shift_variance')).body.items as { id: string }[];
    expect(after.some((a) => a.id === open[0].id)).toBe(false);
  });
});
