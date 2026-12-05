/**
 * Milestone 3 end to end: approval workflows, transfers and in-transit stock,
 * reservations (hold, expiry, sellable stock), barcode stock counts and
 * purchasing, through the real HTTP API and a real PostgreSQL database.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { ApprovalRequestDto, PosCatalogItem, ReservationDto, StockCountDto, TransferDto } from '@mbr/shared';
import { ReservationsService } from '../src/inventory/reservations.service';
import { as, bootApp, login, platformDb, resetAndSeed } from './helpers';

const NILE = 'nile-threads';
type Api = ReturnType<typeof as>;

let app: INestApplication;
let owner: Api;
let karim: Api; // area supervisor: transfers.approve + stock_counts.approve over CAI-CS, CAI-MAA, CAI-HEL
let sara: Api; // branch manager CAI-CS: transfers.request, stock_counts.run
let youssef: Api; // warehouse keeper WH-OCT: transfers.dispatch, purchases.manage, stock_counts.run
let fahad: Api; // branch manager RUH-NKH
let ownerId: string;
let loc: Record<string, string>;
let variants: { id: string; sku: string; barcode: string }[];

beforeAll(async () => {
  await resetAndSeed();
  app = await bootApp();
  const tok = async (email: string) => (await login(app, NILE, `${email}@nile-threads.example`)).accessToken;
  owner = as(app, await tok('owner'));
  karim = as(app, await tok('karim.fathy'));
  sara = as(app, await tok('sara.ibrahim'));
  youssef = as(app, await tok('youssef.nabil'));
  fahad = as(app, await tok('fahad.alotaibi'));
  ownerId = (await owner.get('/auth/me')).body.user.id;
  const locs = (await owner.get('/locations?pageSize=100')).body.items as { id: string; code: string }[];
  loc = Object.fromEntries(locs.map((l) => [l.code, l.id]));
  const db = platformDb();
  try {
    const tenant = await db.selectFrom('tenants').select('id').where('slug', '=', NILE).executeTakeFirstOrThrow();
    variants = await db.selectFrom('productVariants').select(['id', 'sku', 'barcode']).where('tenantId', '=', tenant.id).orderBy('sku').execute();
  } finally {
    await db.destroy();
  }
});

afterAll(async () => {
  await app?.close();
});

async function level(code: string, variantId: string) {
  const db = platformDb();
  try {
    const row = await db
      .selectFrom('stockLevels')
      .select(['onHand', 'reserved'])
      .where('locationId', '=', loc[code]!)
      .where('variantId', '=', variantId)
      .executeTakeFirst();
    return { onHand: row?.onHand ?? 0, reserved: row?.reserved ?? 0 };
  } finally {
    await db.destroy();
  }
}

/** Sets a level through a real ledger movement (so it reconciles), for deterministic fixtures. */
async function setOnHand(code: string, variantId: string, target: number) {
  const db = platformDb();
  try {
    const t = await db.selectFrom('locations').select('tenantId').where('id', '=', loc[code]!).executeTakeFirstOrThrow();
    const cur = await level(code, variantId);
    const diff = target - cur.onHand;
    if (!diff) return;
    await db
      .insertInto('stockMovements')
      .values({ tenantId: t.tenantId, locationId: loc[code]!, variantId, qty: diff, reason: 'adjustment', refType: null, refId: null, userId: null })
      .execute();
    await db
      .insertInto('stockLevels')
      .values({ tenantId: t.tenantId, locationId: loc[code]!, variantId, onHand: target })
      .onConflict((oc) => oc.columns(['tenantId', 'locationId', 'variantId']).doUpdateSet({ onHand: target }))
      .execute();
  } finally {
    await db.destroy();
  }
}

async function alerts(type: string, refId: string) {
  const db = platformDb();
  try {
    return await db.selectFrom('posAlerts').selectAll().where('type', '=', type).where('refId', '=', refId).execute();
  } finally {
    await db.destroy();
  }
}

async function movements(refId: string) {
  const db = platformDb();
  try {
    return await db
      .selectFrom('stockMovements')
      .select(['locationId', 'variantId', 'qty', 'reason', 'bucket', 'userId'])
      .where('refId', '=', refId)
      .orderBy('id')
      .execute();
  } finally {
    await db.destroy();
  }
}

const pendingFor = async (api: Api, documentId: string) => {
  const inbox = (await api.get('/approvals/inbox').expect(200)).body as ApprovalRequestDto[];
  return inbox.find((r) => r.documentId === documentId);
};

const v = (i: number) => variants[i]!.id;

describe('approval workflow engine', () => {
  it("a small transfer needs one stage: the destination's area supervisor", async () => {
    const t = (
      await sara.post('/transfers', { sourceId: loc['WH-OCT'], destinationId: loc['CAI-CS'], lines: [{ variantId: v(0), qty: 3 }] }).expect(201)
    ).body as TransferDto;
    expect(t.status).toBe('pending_approval');
    expect(t.approvals![0]!.stages).toHaveLength(1);
    expect(await pendingFor(sara, t.id)).toBeUndefined(); // requester sees it, cannot act
    expect(await pendingFor(fahad, t.id)).toBeUndefined(); // other region
    const req = (await pendingFor(karim, t.id))!;
    expect(req.canAct).toBe(true);
    const denied = await sara.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(403);
    expect(denied.body.code).toBe('NOT_APPROVER');
    await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200);
    const after = (await sara.get(`/transfers/${t.id}`).expect(200)).body as TransferDto;
    expect(after.status).toBe('approved');
    expect(after.approvals![0]!.actions.map((a) => a.action)).toEqual(['submit', 'approve']);
  });

  it('a quantity threshold adds a second stage that only the owner role at the source can pass', async () => {
    const t = (
      await sara
        .post('/transfers', {
          sourceId: loc['WH-OCT'],
          destinationId: loc['CAI-CS'],
          lines: [
            { variantId: v(1), qty: 12 },
            { variantId: v(2), qty: 10 },
          ],
        })
        .expect(201)
    ).body as TransferDto;
    expect(t.approvals![0]!.stages.map((s) => s.permission)).toEqual(['transfers.approve', 'transfers.approve']);
    const req = (await pendingFor(karim, t.id))!;
    const r1 = (await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200)).body as ApprovalRequestDto;
    expect(r1).toMatchObject({ status: 'pending', currentStage: 2, canAct: false });
    expect(await pendingFor(karim, t.id)).toBeUndefined();
    expect((await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(403)).body.code).toBe('NOT_APPROVER');
    expect(await pendingFor(owner, t.id)).toBeDefined();
    const r2 = (await owner.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200)).body as ApprovalRequestDto;
    expect(r2.status).toBe('approved');
    expect((await sara.get(`/transfers/${t.id}`)).body.status).toBe('approved');
  });

  it('rejection needs a reason, closes the request and blocks dispatch', async () => {
    const t = (
      await sara.post('/transfers', { sourceId: loc['WH-OCT'], destinationId: loc['CAI-CS'], lines: [{ variantId: v(3), qty: 2 }] }).expect(201)
    ).body as TransferDto;
    const req = (await pendingFor(karim, t.id))!;
    await karim.post(`/approvals/${req.id}/decide`, { action: 'reject' }).expect(400);
    await karim.post(`/approvals/${req.id}/decide`, { action: 'reject', comment: 'Not needed this week' }).expect(200);
    expect((await sara.get(`/transfers/${t.id}`)).body.status).toBe('rejected');
    expect((await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(409)).body.code).toBe('INVALID_STATE');
    expect((await youssef.post(`/transfers/${t.id}/dispatch`, {}).expect(409)).body.code).toBe('INVALID_STATE');
  });

  it('return for correction: the requester edits and resubmits, opening a second round with full history', async () => {
    const t = (
      await sara.post('/transfers', { sourceId: loc['WH-OCT'], destinationId: loc['CAI-CS'], lines: [{ variantId: v(4), qty: 9 }] }).expect(201)
    ).body as TransferDto;
    const req = (await pendingFor(karim, t.id))!;
    await karim.post(`/approvals/${req.id}/decide`, { action: 'return', comment: 'Ask for 4' }).expect(200);
    expect((await sara.get(`/transfers/${t.id}`)).body.status).toBe('returned');
    await sara.put(`/transfers/${t.id}`, { lines: [{ variantId: v(4), qty: 4 }] }).expect(200);
    const resubmitted = (await sara.post(`/transfers/${t.id}/submit`).expect(200)).body as TransferDto;
    expect(resubmitted.status).toBe('pending_approval');
    expect(resubmitted.approvals!.map((a) => a.status)).toEqual(['returned', 'pending']);
    expect(resubmitted.approvals![0]!.actions.at(-1)).toMatchObject({ action: 'return', comment: 'Ask for 4' });
  });

  it('workflows are tenant configuration: no applicable stage means automatic approval', async () => {
    expect((await karim.put('/workflows/transfer', { stages: [] }).expect(403)).body.code).toBe('PERMISSION_DENIED');
    const original = ((await owner.get('/workflows').expect(200)).body as { process: string; stages: unknown[] }[]).find(
      (w) => w.process === 'transfer',
    )!;
    // Only transfers worth 50,000 EGP or more need approval.
    await owner
      .put('/workflows/transfer', {
        stages: [
          { nameEn: 'Big ones', nameAr: 'الكبيرة', permission: 'transfers.approve', side: 'destination', minValue: 50000, valueCurrency: 'EGP' },
        ],
      })
      .expect(200);
    const small = (
      await sara.post('/transfers', { sourceId: loc['WH-OCT'], destinationId: loc['CAI-CS'], lines: [{ variantId: v(5), qty: 2 }] }).expect(201)
    ).body as TransferDto;
    expect(small.status).toBe('approved');
    expect(small.approvals![0]!.actions.map((a) => a.action)).toEqual(['submit', 'auto_approve']);
    const big = (
      await sara
        .post('/transfers', {
          sourceId: loc['WH-OCT'],
          destinationId: loc['CAI-CS'],
          lines: [
            { variantId: v(5), qty: 100 },
            { variantId: v(6), qty: 100 },
            { variantId: v(7), qty: 100 },
          ],
        })
        .expect(201)
    ).body as TransferDto;
    expect(big.status).toBe('pending_approval');
    await owner.put('/workflows/transfer', { stages: original.stages }).expect(200);
    // A request already in flight keeps the stages it was submitted with.
    expect(((await sara.get(`/transfers/${big.id}`)).body as TransferDto).approvals![0]!.stages[0]!.nameEn).toBe('Big ones');
    await sara.post(`/transfers/${big.id}/cancel`, {}).expect(200);
  });
});

describe('transfer stock maths', () => {
  let t: TransferDto;
  const a = () => v(8);
  const b = () => v(9);

  beforeAll(async () => {
    await setOnHand('WH-OCT', a(), 50);
    await setOnHand('WH-OCT', b(), 50);
    await setOnHand('CAI-CS', a(), 1);
    await setOnHand('CAI-CS', b(), 0);
    t = (
      await sara
        .post('/transfers', {
          sourceId: loc['WH-OCT'],
          destinationId: loc['CAI-CS'],
          lines: [
            { variantId: a(), qty: 5 },
            { variantId: b(), qty: 4 },
          ],
        })
        .expect(201)
    ).body;
    await karim.post(`/approvals/${(await pendingFor(karim, t.id))!.id}/decide`, { action: 'approve' }).expect(200);
  });

  it("only the source's dispatcher can dispatch", async () => {
    expect((await sara.post(`/transfers/${t.id}/dispatch`, {}).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await fahad.post(`/transfers/${t.id}/receive`, { lines: [{ variantId: a(), qty: 1 }] }).expect(409)).body.code).toBe('INVALID_STATE');
  });

  it('dispatch moves stock out of the source into transit; the destination is unchanged', async () => {
    const res = (
      await youssef
        .post(`/transfers/${t.id}/dispatch`, {
          lines: [
            { variantId: a(), qty: 5 },
            { variantId: b(), qty: 3 },
          ],
        })
        .expect(200)
    ).body as TransferDto;
    expect(res.status).toBe('in_transit');
    expect(res.totals).toMatchObject({ requested: 9, dispatched: 8, inTransit: 8 });
    expect(await level('WH-OCT', a())).toMatchObject({ onHand: 45 });
    expect(await level('WH-OCT', b())).toMatchObject({ onHand: 47 });
    expect(await level('CAI-CS', a())).toMatchObject({ onHand: 1 });
    const stock = (await sara.get(`/stock?locationId=${loc['CAI-CS']}&search=${variants[8]!.sku}`).expect(200)).body.items as {
      inTransitIn: number;
      variant: { id: string };
    }[];
    expect(stock.find((r) => r.variant.id === a())!.inTransitIn).toBe(5);
    const mv = await movements(t.id);
    expect(mv.map((m) => [m.reason, m.qty])).toEqual([
      ['transfer_out', -5],
      ['transfer_out', -3],
    ]);
  });

  it('partial receipt keeps the rest in transit', async () => {
    const res = (await sara.post(`/transfers/${t.id}/receive`, { lines: [{ variantId: a(), qty: 3 }], final: false }).expect(200))
      .body as TransferDto;
    expect(res.status).toBe('partially_received');
    expect(res.totals.inTransit).toBe(5);
    expect(await level('CAI-CS', a())).toMatchObject({ onHand: 4 });
  });

  it('a final receipt that differs from the dispatch is flagged and alerted', async () => {
    const res = (
      await sara
        .post(`/transfers/${t.id}/receive`, {
          lines: [
            { variantId: a(), qty: 1 },
            { variantId: b(), qty: 3 },
          ],
          final: true,
          note: 'One missing',
        })
        .expect(200)
    ).body as TransferDto;
    expect(res).toMatchObject({ status: 'received', hasDiscrepancy: true });
    expect(res.totals).toMatchObject({ dispatched: 8, received: 7, inTransit: 0 });
    expect(await level('CAI-CS', a())).toMatchObject({ onHand: 5 });
    expect(await level('CAI-CS', b())).toMatchObject({ onHand: 3 });
    const [alert] = await alerts('transfer_discrepancy', t.id);
    expect(alert!.locationId).toBe(loc['CAI-CS']);
    expect((alert!.details as { lines: { difference: number }[] }).lines).toEqual([
      expect.objectContaining({ variantId: a(), dispatched: 5, received: 4, difference: -1 }),
    ]);
  });

  it('cannot dispatch more than is available at the source', async () => {
    await setOnHand('CAI-MAA', v(10), 2);
    const big = (
      await sara.post('/transfers', { sourceId: loc['CAI-MAA'], destinationId: loc['CAI-CS'], lines: [{ variantId: v(10), qty: 5 }] }).expect(201)
    ).body as TransferDto;
    await karim.post(`/approvals/${(await pendingFor(karim, big.id))!.id}/decide`, { action: 'approve' }).expect(200);
    const err = await owner.post(`/transfers/${big.id}/dispatch`, {}).expect(409);
    expect(err.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await level('CAI-MAA', v(10))).toMatchObject({ onHand: 2 });
  });
});

describe('reservations', () => {
  let variantId: string;
  const variant = () => variantId;
  let till: { id: string };

  beforeAll(async () => {
    // A variant nothing else holds at Maadi (the seed already has a reservation there).
    for (let i = 12; i < variants.length; i++) {
      if ((await level('CAI-MAA', v(i))).reserved === 0) {
        variantId = v(i);
        break;
      }
    }
    await setOnHand('CAI-MAA', variant(), 3);
    till = { id: randomUUID() };
    await owner.post('/pos/devices', { id: till.id, locationId: loc['CAI-MAA'], name: 'Reservation test till' }).expect(201);
  });

  const create = async (qty = 1) =>
    (
      await sara
        .post('/reservations', {
          sourceId: loc['CAI-MAA'],
          requestingLocationId: loc['CAI-CS'],
          variantId: variant(),
          qty,
          customer: { name: 'Laila Hassan', mobile: '01099887766' },
        })
        .expect(201)
    ).body as ReservationDto;
  const approve = async (id: string, status = 200) => {
    const req = (await pendingFor(karim, id))!;
    return karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(status);
  };

  it('holds nothing before approval; on approval reserves at the source and creates the transfer', async () => {
    const r = await create();
    expect(r.status).toBe('pending_approval');
    expect(await level('CAI-MAA', variant())).toEqual({ onHand: 3, reserved: 0 });
    await approve(r.id);
    const held = (await sara.get(`/reservations/${r.id}`).expect(200)).body as ReservationDto;
    expect(held.status).toBe('held');
    expect(new Date(held.expiresAt!).getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000); // holdHours default 48
    expect(held.transfer).toMatchObject({ status: 'approved' });
    expect(await level('CAI-MAA', variant())).toEqual({ onHand: 3, reserved: 1 });
    expect((await movements(r.id)).map((m) => [m.reason, m.bucket, m.qty])).toEqual([['reservation_hold', 'reserved', 1]]);
    expect(held.customer).toEqual({ name: 'Laila Hassan', mobile: '01099887766' });
  });

  it('the till sees the hold, and selling into it is reported (never rejected)', async () => {
    const cat = (await owner.get(`/pos/devices/${till.id}/catalog`).expect(200)).body.items as PosCatalogItem[];
    const item = cat.find((c) => c.variantId === variant())!;
    expect(item).toMatchObject({ onHand: 3, reserved: 1 });
    const shiftId = randomUUID();
    const sale = {
      id: randomUUID(),
      receiptNo: 'RSV-00001',
      kind: 'sale',
      shiftId,
      cashierId: ownerId,
      lines: [{ id: randomUUID(), variantId: variant(), qty: 3, unitPrice: item.price, discountPct: 0 }],
      payments: [{ method: 'cash', amount: (Number(item.price) * 3).toFixed(2) }],
    };
    const at = new Date().toISOString();
    const res = await owner
      .post('/pos/sync', {
        deviceId: till.id,
        appVersion: 'test',
        events: [
          { id: randomUUID(), seq: 1, occurredAt: at, type: 'shift.open', payload: { shiftId, cashierId: ownerId, openingFloat: '500.00' } },
          { id: randomUUID(), seq: 2, occurredAt: at, type: 'sale.record', payload: { sale } },
        ],
      })
      .expect(200);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['applied', 'applied']);
    expect(await level('CAI-MAA', variant())).toEqual({ onHand: 0, reserved: 1 });
    expect(await alerts('reserved_stock_sold', sale.id)).toHaveLength(1);
    await setOnHand('CAI-MAA', variant(), 3);
  });

  it('a hold cannot be promised twice: approval fails when the units are already held', async () => {
    const r = await create(3);
    const err = await approve(r.id, 409);
    expect(err.body.code).toBe('INSUFFICIENT_STOCK');
    expect((await sara.get(`/reservations/${r.id}`)).body.status).toBe('pending_approval');
    await sara.post(`/reservations/${r.id}/cancel`, { reason: 'test' }).expect(200);
  });

  it('expired holds are released by the sweeper and the fulfilment transfer is cancelled', async () => {
    const r = await create();
    await approve(r.id);
    expect(await level('CAI-MAA', variant())).toMatchObject({ reserved: 2 });
    const sweeper = app.get(ReservationsService);
    // The seeded hold (40 h left) goes first; ours (48 h) are still valid at +45 h.
    expect(await sweeper.sweep(new Date(Date.now() + 45 * 3_600_000))).toBe(1);
    expect(await level('CAI-MAA', variant())).toMatchObject({ reserved: 2 });
    expect(await sweeper.sweep(new Date(Date.now() + 49 * 3_600_000))).toBe(2);
    const after = (await sara.get(`/reservations/${r.id}`)).body as ReservationDto;
    expect(after.status).toBe('expired');
    expect(after.transfer!.status).toBe('cancelled');
    expect(await level('CAI-MAA', variant())).toEqual({ onHand: 3, reserved: 0 });
    expect(await alerts('reservation_expired', r.id)).toHaveLength(1);
  });

  it('dispatching the reservation transfer turns the hold into a shipment; receipt marks it arrived', async () => {
    const r = await create();
    await approve(r.id);
    const held = (await sara.get(`/reservations/${r.id}`)).body as ReservationDto;
    await owner.post(`/transfers/${held.transfer!.id}/dispatch`, {}).expect(200);
    expect(await level('CAI-MAA', variant())).toEqual({ onHand: 2, reserved: 0 });
    expect((await sara.get(`/reservations/${r.id}`)).body.status).toBe('in_transit');
    expect((await sara.post(`/transfers/${held.transfer!.id}/cancel`, {}).expect(409)).body.code).toBe('INVALID_STATE');
    await sara.post(`/transfers/${held.transfer!.id}/receive`, { lines: [{ variantId: variant(), qty: 1 }] }).expect(200);
    expect((await sara.get(`/reservations/${r.id}`)).body.status).toBe('arrived');
    const mv = await movements(r.id);
    expect(mv.map((m) => [m.reason, m.qty])).toEqual([
      ['reservation_hold', 1],
      ['reservation_release', -1],
    ]);
  });
});

describe('barcode stock counts', () => {
  let count: StockCountDto;
  const a = () => variants[14]!;
  const b = () => variants[15]!;

  beforeAll(async () => {
    await setOnHand('CAI-CS', a().id, 4);
    await setOnHand('CAI-CS', b().id, 2);
  });

  it('only one open count per location', async () => {
    count = (await sara.post('/stock-counts', { locationId: loc['CAI-CS'], scope: 'partial' }).expect(201)).body;
    expect((await sara.post('/stock-counts', { locationId: loc['CAI-CS'], scope: 'partial' }).expect(409)).body.code).toBe('CONFLICT');
    expect((await sara.post('/stock-counts', { locationId: loc['CAI-MAA'], scope: 'partial' }).expect(403)).body.code).toBe('OUT_OF_SCOPE');
  });

  it('scans build up the counted quantity per variant', async () => {
    for (let i = 0; i < 3; i++) await sara.post(`/stock-counts/${count.id}/scan`, { barcode: a().barcode }).expect(200);
    const set = (await sara.post(`/stock-counts/${count.id}/scan`, { barcode: b().barcode, qty: 5, mode: 'set' }).expect(200)).body;
    expect(set.countedQty).toBe(5);
    await sara.post(`/stock-counts/${count.id}/scan`, { barcode: '0000000000000' }).expect(404);
  });

  it('submitting computes shortage and surplus but leaves book stock untouched until approval', async () => {
    const res = (await sara.post(`/stock-counts/${count.id}/submit`).expect(200)).body as StockCountDto;
    expect(res.status).toBe('pending_approval');
    expect(res.summary).toMatchObject({ surplus: 3, shortage: 1, linesWithVariance: 2 });
    expect(res.lines!.find((l) => l.variant.id === a().id)).toMatchObject({ countedQty: 3, bookQty: 4, variance: -1 });
    expect(await level('CAI-CS', a().id)).toMatchObject({ onHand: 4 });
    expect((await sara.post(`/stock-counts/${count.id}/scan`, { barcode: a().barcode }).expect(409)).body.code).toBe('INVALID_STATE');
  });

  it('approval posts count adjustments referencing the count', async () => {
    const req = (await pendingFor(karim, count.id))!;
    expect(req.process).toBe('stock_count');
    await karim.post(`/approvals/${req.id}/decide`, { action: 'approve', comment: 'OK' }).expect(200);
    expect(await level('CAI-CS', a().id)).toMatchObject({ onHand: 3 });
    expect(await level('CAI-CS', b().id)).toMatchObject({ onHand: 5 });
    const mv = await movements(count.id);
    expect(mv.map((m) => [m.reason, m.qty]).sort()).toEqual([
      ['count_adjustment', -1],
      ['count_adjustment', 3],
    ]);
    expect((await sara.get(`/stock-counts/${count.id}`)).body.status).toBe('approved');
  });

  it('a rejected count never touches stock; a count with no variance needs no approval', async () => {
    const c = (await sara.post('/stock-counts', { locationId: loc['CAI-CS'], scope: 'partial' }).expect(201)).body as StockCountDto;
    await sara.post(`/stock-counts/${c.id}/scan`, { barcode: a().barcode, qty: 20, mode: 'set' }).expect(200);
    await sara.post(`/stock-counts/${c.id}/submit`).expect(200);
    // |variance| = 17 >= 10: the owner sign-off stage applies too; supervisor rejects at stage 1.
    const req = (await pendingFor(karim, c.id))!;
    expect(req.stages).toHaveLength(2);
    await karim.post(`/approvals/${req.id}/decide`, { action: 'reject', comment: 'Mis-scan, recount' }).expect(200);
    expect(await level('CAI-CS', a().id)).toMatchObject({ onHand: 3 });

    const z = (await sara.post('/stock-counts', { locationId: loc['CAI-CS'], scope: 'partial' }).expect(201)).body as StockCountDto;
    await sara.post(`/stock-counts/${z.id}/scan`, { variantId: a().id, qty: 3, mode: 'set' }).expect(200);
    expect(((await sara.post(`/stock-counts/${z.id}/submit`).expect(200)).body as StockCountDto).status).toBe('approved');
  });

  it('a full count treats stocked variants that were never scanned as counted zero', async () => {
    const c = (await youssef.post('/stock-counts', { locationId: loc['WH-RUH'], scope: 'full' }).expect(403)).body;
    expect(c.code).toBe('OUT_OF_SCOPE');
    const full = (await owner.post('/stock-counts', { locationId: loc['DMM-SHT'], scope: 'full' }).expect(201)).body as StockCountDto;
    await owner.post(`/stock-counts/${full.id}/scan`, { barcode: a().barcode }).expect(200);
    const res = (await owner.post(`/stock-counts/${full.id}/submit`).expect(200)).body as StockCountDto;
    expect(res.lines!.length).toBeGreaterThan(10);
    expect(res.lines!.filter((l) => l.variant.id !== a().id).every((l) => l.countedQty === 0)).toBe(true);
    await owner.post(`/stock-counts/${full.id}/cancel`).expect(200);
  });
});

describe('purchasing, stock-in and payables', () => {
  it('receives a purchase order in two goes, flags the short line and tracks what is owed', async () => {
    const suppliers = (await youssef.get('/suppliers').expect(200)).body.items as { id: string; code: string }[];
    const supplier = suppliers.find((s) => s.code === 'RUH-FAB')!;
    await youssef.post('/suppliers', { code: 'NEW', name: 'x' }).expect(403); // suppliers.manage is head office
    const before = await level('WH-OCT', v(16));
    const po = (
      await youssef
        .post('/purchase-orders', {
          supplierId: supplier.id,
          locationId: loc['WH-OCT'],
          currency: 'EGP',
          lines: [
            { variantId: v(16), qty: 10, unitCost: '100' },
            { variantId: v(17), qty: 5, unitCost: '80.50' },
          ],
        })
        .expect(201)
    ).body;
    expect(po).toMatchObject({ status: 'ordered', total: '1402.50' });
    const r1 = (await youssef.post(`/purchase-orders/${po.id}/receive`, { lines: [{ variantId: v(16), qty: 10 }], invoiceNo: 'INV-1' }).expect(200))
      .body;
    expect(r1.status).toBe('partially_received');
    const r2 = (await youssef.post(`/purchase-orders/${po.id}/receive`, { lines: [{ variantId: v(17), qty: 4 }], close: true }).expect(200)).body;
    expect(r2.status).toBe('received');
    expect(r2.receipts).toHaveLength(2);
    expect(await level('WH-OCT', v(16))).toMatchObject({ onHand: before.onHand + 10 });
    const [alert] = await alerts('receipt_discrepancy', po.id);
    expect((alert!.details as { lines: unknown[] }).lines).toEqual([expect.objectContaining({ ordered: 5, received: 4, difference: -1 })]);

    const paid = (await owner.post(`/suppliers/${supplier.id}/payments`, { currency: 'EGP', amount: '1000' }).expect(201)).body;
    expect(paid.balances).toEqual([{ currency: 'EGP', received: '1322.00', paid: '1000.00', owed: '322.00' }]);
  });

  it('manufacture stock-in writes its own movement type and can be switched off per company', async () => {
    const gr = (await youssef.post('/goods-receipts/manufacture', { locationId: loc['WH-OCT'], lines: [{ variantId: v(18), qty: 12 }] }).expect(201))
      .body;
    expect((await movements(gr.id)).map((m) => [m.reason, m.qty])).toEqual([['manufacture_receipt', 12]]);
    const labels = (await youssef.get(`/labels?locationId=${loc['WH-OCT']}&receiptId=${gr.id}`).expect(200)).body;
    expect(labels.items[0]).toMatchObject({ copies: 12, barcode: variants[18]!.barcode, price: null });
    await owner.patch('/settings', { inventory: { manufacturing: false } }).expect(200);
    const off = await youssef.post('/goods-receipts/manufacture', { locationId: loc['WH-OCT'], lines: [{ variantId: v(18), qty: 1 }] }).expect(403);
    expect(off.body.code).toBe('PROCESS_DISABLED');
    await owner.patch('/settings', { inventory: { manufacturing: true } }).expect(200);
  });
});

describe('stock screens, reports and alerts', () => {
  it("stock-health reports respect the user's scope", async () => {
    const low = (await karim.get('/reports/low-stock?pageSize=200').expect(200)).body;
    expect(low.threshold).toBe(2);
    expect(low.items.length).toBeGreaterThan(0);
    const karimLocs = new Set([loc['CAI-CS'], loc['CAI-MAA'], loc['CAI-HEL']]);
    expect(low.items.every((r: { location: { id: string }; available: number }) => karimLocs.has(r.location.id) && r.available <= 2)).toBe(true);
    const slow = (await owner.get('/reports/slow-moving').expect(200)).body;
    expect(slow.days).toBe(60);
    expect(slow.total).toBeGreaterThan(0);
    const summary = (await youssef.get('/stock/summary').expect(200)).body as { location: { code: string } }[];
    expect(summary.map((s) => s.location.code)).toEqual(['WH-OCT']);
  });

  it('the warehouse keeper sees inventory alerts of the warehouse without POS monitoring rights', async () => {
    const res = (await youssef.get('/pos/alerts?pageSize=100').expect(200)).body as { items: { type: string; location: { code: string } }[] };
    expect(res.items.length).toBeGreaterThan(0);
    expect(
      res.items.every(
        (a) =>
          a.location.code === 'WH-OCT' &&
          ['negative_stock', 'reserved_stock_sold', 'transfer_discrepancy', 'receipt_discrepancy', 'reservation_expired'].includes(a.type),
      ),
    ).toBe(true);
    const omar = as(app, (await login(app, NILE, 'omar.hassan@nile-threads.example')).accessToken);
    expect((await omar.get('/pos/alerts').expect(403)).body.code).toBe('PERMISSION_DENIED');
  });

  it('the seeded inbox gives the area supervisor his pending approvals', async () => {
    const s = (await karim.get('/approvals/summary').expect(200)).body;
    expect(s.pending).toBeGreaterThanOrEqual(3);
    expect(s.byProcess.transfer).toBeGreaterThanOrEqual(2);
    expect(s.byProcess.stock_count).toBeGreaterThanOrEqual(1);
  });
});
