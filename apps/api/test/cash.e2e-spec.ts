/**
 * Milestone 4 end to end: branch cashboxes (periods, shift inflows, count &
 * remit, remittances in transit and their receipt), expenses (limits,
 * amount-based approvals, payment from the box, receipts), the four-eyes rule
 * and the httpOnly refresh cookie - through the real HTTP API and PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { fromMinor, toMinor, type ApprovalRequestDto, type CashboxDto, type ExpenseDto, type PosCatalogItem, type RemittanceDto } from '@mbr/shared';
import { as, bootApp, login, platformDb, resetAndSeed } from './helpers';

const NILE = 'nile-threads';
type Api = ReturnType<typeof as>;

let app: INestApplication;
let tokens: Record<string, string>;
let owner: Api;
let mona: Api; // head office admin (all branches): cashbox.confirm, expenses.approve
let karim: Api; // area supervisor CAI-CS/CAI-MAA/CAI-HEL: expenses.approve, cashbox.approve
let sara: Api; // branch manager CAI-CS: expenses.record, cashbox.remit
let omar: Api; // cashier CAI-CS
let baytOwner: Api;
let omarId: string;
let loc: Record<string, string>;
let tenantId: string;
let categoryId: string;

beforeAll(async () => {
  await resetAndSeed();
  app = await bootApp();
  const tok = async (slug: string, email: string) => (await login(app, slug, email)).accessToken;
  tokens = {
    owner: await tok(NILE, 'owner@nile-threads.example'),
    mona: await tok(NILE, 'mona.adel@nile-threads.example'),
    karim: await tok(NILE, 'karim.fathy@nile-threads.example'),
    sara: await tok(NILE, 'sara.ibrahim@nile-threads.example'),
    omar: await tok(NILE, 'omar.hassan@nile-threads.example'),
    bayt: await tok('bayt-alazyaa', 'owner@bayt-alazyaa.example'),
  };
  owner = as(app, tokens.owner!);
  mona = as(app, tokens.mona!);
  karim = as(app, tokens.karim!);
  sara = as(app, tokens.sara!);
  omar = as(app, tokens.omar!);
  baytOwner = as(app, tokens.bayt!);
  omarId = (await omar.get('/auth/me')).body.user.id;
  const locs = (await owner.get('/locations?pageSize=100')).body.items as { id: string; code: string; tenantId?: string }[];
  loc = Object.fromEntries(locs.map((l) => [l.code, l.id]));
  categoryId = ((await owner.get('/expense-categories').expect(200)).body as { id: string; isActive: boolean }[]).find((c) => c.isActive)!.id;
  const db = platformDb();
  try {
    tenantId = (await db.selectFrom('tenants').select('id').where('slug', '=', NILE).executeTakeFirstOrThrow()).id;
  } finally {
    await db.destroy();
  }
  // Deterministic limits for CAI-CS: 2,000 per expense, no monthly cap (the seeded month may already be near it).
  await owner.put(`/expense-limits/${loc['CAI-CS']}`, { perExpense: '2000', monthly: null }).expect(200);
});

afterAll(async () => {
  await app?.close();
});

const egp = (n: number) => fromMinor(Math.round(n * 100), 'EGP');

async function balance(code: string): Promise<number> {
  const box = (await owner.get(`/cashboxes/${loc[code]}`).expect(200)).body as CashboxDto;
  return Number(box.balance);
}

/** Fixture: cash into the open period as if a shift had closed (keeps tests independent of seeded balances). */
async function topUp(code: string, amount: number) {
  const db = platformDb();
  try {
    const p = await db
      .selectFrom('cashboxPeriods')
      .select(['id', 'currency'])
      .where('locationId', '=', loc[code]!)
      .where('status', '=', 'open')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('cashboxMovements')
      .values({
        tenantId,
        periodId: p.id,
        locationId: loc[code]!,
        currency: p.currency,
        kind: 'shift_close',
        amount: String(amount),
        refType: 'shift',
        refId: randomUUID(),
      })
      .execute();
  } finally {
    await db.destroy();
  }
}

async function alertsFor(type: string, refId: string) {
  const db = platformDb();
  try {
    return await db.selectFrom('posAlerts').selectAll().where('type', '=', type).where('refId', '=', refId).execute();
  } finally {
    await db.destroy();
  }
}

async function newExpense(api: Api, amount: string, code = 'CAI-CS', status = 201): Promise<ExpenseDto> {
  const res = await api.post('/expenses', { locationId: loc[code], categoryId, amount, description: `Test ${amount}` });
  expect(res.status).toBe(status);
  return res.body;
}

const pending = (e: { approvals?: ApprovalRequestDto[] }) => e.approvals?.find((a) => a.status === 'pending');

/** Approves the current stage repeatedly until the request is no longer pending (or the API refuses). */
async function approveAll(api: Api, getDoc: () => Promise<{ approvals?: ApprovalRequestDto[] }>) {
  for (let i = 0; i < 5; i++) {
    const p = pending(await getDoc());
    if (!p) return null;
    const res = await api.post(`/approvals/${p.id}/decide`, { action: 'approve' });
    if (res.status !== 200) return res;
  }
  return null;
}

describe('cashboxes', () => {
  it("one box per branch, limited to the viewer's branches; the balance is the ledger's sum", async () => {
    const all = (await owner.get('/cashboxes').expect(200)).body as CashboxDto[];
    const db = platformDb();
    try {
      const branches = await db
        .selectFrom('locations')
        .select('id')
        .where('tenantId', '=', tenantId)
        .where('type', '=', 'branch')
        .where('isActive', '=', true)
        .execute();
      expect(all.map((b) => b.location.id).sort()).toEqual(branches.map((b) => b.id).sort());
      for (const box of all.filter((b) => b.openPeriod)) {
        const { sum } = await db
          .selectFrom('cashboxMovements')
          .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('amount'), eb.val('0')).as('sum'))
          .where('periodId', '=', box.openPeriod!.id)
          .executeTakeFirstOrThrow();
        expect({ code: box.location.code, balance: box.balance }).toEqual({
          code: box.location.code,
          balance: fromMinor(toMinor(String(sum), box.currency), box.currency),
        });
      }
    } finally {
      await db.destroy();
    }
    const mine = (await sara.get('/cashboxes').expect(200)).body as CashboxDto[];
    expect(mine.map((b) => b.location.code)).toEqual(['CAI-CS']);
    await sara.get(`/cashboxes/${loc['CAI-MAA']}`).expect(403);
    // Another company sees only its own boxes and cannot read ours.
    const bayt = (await baytOwner.get('/cashboxes').expect(200)).body as CashboxDto[];
    expect(bayt.every((b) => !Object.values(loc).includes(b.location.id))).toBe(true);
    expect((await baytOwner.get(`/cashboxes/${loc['CAI-CS']}`)).status).toBeGreaterThanOrEqual(403);
  });

  it('a shift closed on the till moves its cash (minus the float) into the box, exactly once', async () => {
    const deviceId = randomUUID();
    await omar.post('/pos/devices', { id: deviceId, locationId: loc['CAI-CS'], name: 'Cash test till' }).expect(201);
    const device = (await omar.get(`/pos/devices/${deviceId}`)).body;
    const catalog = (await omar.get(`/pos/devices/${deviceId}/catalog`).expect(200)).body.items as PosCatalogItem[];
    const item = catalog.find((c) => c.price && c.isActive)!;
    let seq = 0;
    const ev = (type: string, payload: unknown) => ({ id: randomUUID(), seq: ++seq, occurredAt: new Date().toISOString(), type, payload });
    const shiftId = randomUUID();
    const sale = {
      id: randomUUID(),
      receiptNo: `${device.code ?? 'T'}-90001`,
      kind: 'sale',
      shiftId,
      cashierId: omarId,
      lines: [{ id: randomUUID(), variantId: item.variantId, qty: 1, unitPrice: item.price!, discountPct: 0 }],
      payments: [{ method: 'cash', amount: item.price!, tendered: item.price! }],
    };
    const before = await balance('CAI-CS');
    const open = ev('shift.open', { shiftId, cashierId: omarId, openingFloat: '1000.00' });
    const sold = ev('sale.record', { sale });
    const close = ev('shift.close', { shiftId, cashierId: omarId, countedCash: egp(1000 + Number(item.price)), note: null });
    const res = await omar
      .post('/pos/sync', {
        deviceId,
        appVersion: 'test',
        events: [open, sold, close],
      })
      .expect(200);
    expect(res.body.results.map((r: { status: string; code?: string }) => r.code ?? r.status)).toEqual(['applied', 'applied', 'applied']);
    expect(await balance('CAI-CS')).toBeCloseTo(before + Number(item.price), 2);
    // The close is re-delivered by a flaky network: nothing changes.
    await omar.post('/pos/sync', { deviceId, appVersion: 'test', events: [{ ...close, id: randomUUID(), seq: ++seq }] }).expect(200);
    expect(await balance('CAI-CS')).toBeCloseTo(before + Number(item.price), 2);
    const box = (await owner.get(`/cashboxes/${loc['CAI-CS']}`)).body as CashboxDto;
    const period = (await owner.get(`/cashbox-periods/${box.openPeriod!.id}`).expect(200)).body;
    expect(period.movements.filter((m: { kind: string; refId: string }) => m.kind === 'shift_close' && m.refId === shiftId)).toHaveLength(1);
  });
});

describe('expenses', () => {
  it('below every threshold: paid at once from the box', async () => {
    await topUp('CAI-CS', 5000);
    const before = await balance('CAI-CS');
    const e = await newExpense(sara, '120.50');
    expect(e).toMatchObject({ status: 'paid', currency: 'EGP', amount: '120.50' });
    expect(e.periodId).toBeTruthy();
    expect(await balance('CAI-CS')).toBeCloseTo(before - 120.5, 2);
  });

  it('above the EGP 500 stage: waits for a supervisor at that branch, then is paid', async () => {
    const before = await balance('CAI-CS');
    const e = await newExpense(sara, '800');
    expect(e.status).toBe('pending_approval');
    expect(await balance('CAI-CS')).toBeCloseTo(before, 2);
    const inbox = (await karim.get('/approvals/inbox').expect(200)).body as ApprovalRequestDto[];
    const req = inbox.find((r) => r.documentId === e.id)!;
    expect(req).toMatchObject({ process: 'expense', amount: '800.00', currency: 'EGP', canAct: true });
    await sara.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(403);
    await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200);
    const paid = (await sara.get(`/expenses/${e.id}`).expect(200)).body as ExpenseDto;
    expect(paid.status).toBe('paid');
    expect(await balance('CAI-CS')).toBeCloseTo(before - 800, 2);
  });

  it('over the branch limit: flagged and alerted; a small over-limit expense still needs an approval', async () => {
    const e = await newExpense(sara, '2100');
    expect(e.overLimit).toEqual({ perExpense: true, monthly: false });
    expect(await alertsFor('expense_over_limit', e.id)).toHaveLength(1);
    expect(await approveAll(karim, async () => (await karim.get(`/expenses/${e.id}`)).body)).toBeNull();
    expect((await sara.get(`/expenses/${e.id}`)).body.status).toBe('paid');

    // Below every configured amount stage but above the branch's own limit: the engine adds an implicit stage.
    await owner.put(`/expense-limits/${loc['CAI-CS']}`, { perExpense: '300', monthly: null }).expect(200);
    try {
      const small = await newExpense(sara, '400');
      expect(small).toMatchObject({ status: 'pending_approval', overLimit: { perExpense: true, monthly: false } });
      const req = pending((await karim.get(`/expenses/${small.id}`)).body)!;
      expect(req.stages.map((st) => st.nameEn)).toEqual(['Above branch limit']);
      await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200);
      expect((await sara.get(`/expenses/${small.id}`)).body.status).toBe('paid');
    } finally {
      await owner.put(`/expense-limits/${loc['CAI-CS']}`, { perExpense: '2000', monthly: null }).expect(200);
    }
  });

  it('cannot pay more than the box holds: the final approval is refused and nothing moves', async () => {
    const before = await balance('CAI-CS');
    const e = await newExpense(sara, egp(before + 100));
    const refused = await approveAll(owner, async () => (await owner.get(`/expenses/${e.id}`)).body);
    expect(refused?.status).toBe(409);
    expect(refused?.body.code).toBe('INSUFFICIENT_CASH');
    expect((await sara.get(`/expenses/${e.id}`)).body.status).toBe('pending_approval');
    expect(await balance('CAI-CS')).toBeCloseTo(before, 2);
    expect((await sara.post(`/expenses/${e.id}/cancel`).expect(200)).body.status).toBe('cancelled');
  });

  it('rejected expenses never touch the box; returned ones are corrected and resubmitted', async () => {
    const before = await balance('CAI-CS');
    const r = await newExpense(sara, '650');
    const reqR = pending((await karim.get(`/expenses/${r.id}`)).body)!;
    await karim.post(`/approvals/${reqR.id}/decide`, { action: 'reject', comment: 'Not a branch expense' }).expect(200);
    expect((await sara.get(`/expenses/${r.id}`)).body.status).toBe('rejected');

    const t = await newExpense(sara, '700');
    const reqT = pending((await karim.get(`/expenses/${t.id}`)).body)!;
    await karim.post(`/approvals/${reqT.id}/decide`, { action: 'return', comment: 'Attach the invoice and fix the amount' }).expect(200);
    expect((await sara.get(`/expenses/${t.id}`)).body.status).toBe('returned');
    await sara.patch(`/expenses/${t.id}`, { amount: '450' }).expect(200);
    const again = (await sara.post(`/expenses/${t.id}/resubmit`).expect(200)).body as ExpenseDto;
    expect(again).toMatchObject({ amount: '450.00', status: 'paid' }); // under 500 now: no stage applies
    expect(await balance('CAI-CS')).toBeCloseTo(before - 450, 2);
  });

  it('receipt photos: required when the company says so, stored, and served back only to the tenant', async () => {
    await owner.patch('/settings', { cash: { receiptRequired: true } }).expect(200);
    try {
      expect((await sara.post('/expenses', { locationId: loc['CAI-CS'], categoryId, amount: '50', description: 'No receipt' })).body.code).toBe(
        'RECEIPT_REQUIRED',
      );
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      const server = app.getHttpServer();
      const bad = await request(server)
        .post('/api/v1/expenses')
        .set('authorization', `Bearer ${tokens.sara}`)
        .field({ locationId: loc['CAI-CS']!, categoryId, amount: '50', description: 'Wrong file' })
        .attach('receipt', Buffer.from('hello'), { filename: 'r.txt', contentType: 'text/plain' });
      expect(bad.status).toBe(400);
      const ok = await request(server)
        .post('/api/v1/expenses')
        .set('authorization', `Bearer ${tokens.sara}`)
        .field({ locationId: loc['CAI-CS']!, categoryId, amount: '50', description: 'Taxi with receipt' })
        .attach('receipt', png, { filename: 'taxi.png', contentType: 'image/png' })
        .expect(201);
      expect(ok.body).toMatchObject({ hasReceipt: true, receiptName: 'taxi.png', status: 'paid' });
      const file = await request(server)
        .get(`/api/v1/expenses/${ok.body.id}/receipt`)
        .set('authorization', `Bearer ${tokens.karim}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(file.headers['content-type']).toContain('image/png');
      expect(Buffer.compare(file.body as Buffer, png)).toBe(0);
      expect((await baytOwner.get(`/expenses/${ok.body.id}/receipt`)).status).toBe(404);
      expect((await baytOwner.get(`/expenses/${ok.body.id}`)).status).toBe(404);
    } finally {
      await owner.patch('/settings', { cash: { receiptRequired: false } }).expect(200);
    }
  });
});

describe('closing the box and remitting', () => {
  it('count & remit: shortage recorded and alerted, the rest carries over, cash is in transit until received', async () => {
    await topUp('CAI-CS', 3000);
    const expected = await balance('CAI-CS');
    const counted = expected - 30;
    const res = await sara
      .post(`/cashboxes/${loc['CAI-CS']}/close`, {
        countedCash: egp(counted),
        remitAmount: egp(counted - 200),
        destination: 'bank',
        reference: 'DEP-7781',
        note: 'Short 30 - under review',
      })
      .expect(200);
    const { period, remittance } = res.body as {
      period: { id: string; status: string; variance: string; carriedOver: string };
      remittance: RemittanceDto;
    };
    expect(period).toMatchObject({ status: 'closed', variance: '-30.00', carriedOver: '200.00' });
    expect(remittance).toMatchObject({ status: 'pending_approval', amount: egp(counted - 200), destination: 'bank' });
    expect(await alertsFor('cashbox_shortage', period.id)).toHaveLength(1);
    // A fresh period opened with what stayed in the box.
    const box = (await owner.get(`/cashboxes/${loc['CAI-CS']}`)).body as CashboxDto;
    expect(box.openPeriod!.openingBalance).toBe('200.00');
    expect(box.balance).toBe('200.00');

    const req = pending((await karim.get(`/remittances/${remittance.id}`).expect(200)).body)!;
    await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200);
    expect((await karim.get(`/remittances/${remittance.id}`)).body.status).toBe('in_transit');
    // Only head office (cashbox.confirm) confirms receipt.
    await sara.post(`/remittances/${remittance.id}/confirm`, { receivedAmount: remittance.amount }).expect(403);
    const received = (
      await mona.post(`/remittances/${remittance.id}/confirm`, { receivedAmount: egp(counted - 205), note: 'Bank counted 5 less' }).expect(200)
    ).body as RemittanceDto;
    expect(received).toMatchObject({ status: 'received', difference: '-5.00' });
    expect(await alertsFor('remittance_discrepancy', remittance.id)).toHaveLength(1);
    await mona.post(`/remittances/${remittance.id}/confirm`, { receivedAmount: '1' }).expect(409);
  });

  it('a rejected remittance puts the cash back into the open period', async () => {
    await topUp('CAI-CS', 1000);
    const expected = await balance('CAI-CS');
    const { remittance } = (
      await sara
        .post(`/cashboxes/${loc['CAI-CS']}/close`, { countedCash: egp(expected), remitAmount: egp(expected - 100), destination: 'head_office' })
        .expect(200)
    ).body as { remittance: RemittanceDto };
    expect(await balance('CAI-CS')).toBeCloseTo(100, 2);
    const req = pending((await karim.get(`/remittances/${remittance.id}`)).body)!;
    await karim.post(`/approvals/${req.id}/decide`, { action: 'reject', comment: 'Wrong destination, deposit at the bank' }).expect(200);
    expect((await karim.get(`/remittances/${remittance.id}`)).body.status).toBe('rejected');
    expect(await balance('CAI-CS')).toBeCloseTo(expected, 2);
    const box = (await owner.get(`/cashboxes/${loc['CAI-CS']}`)).body as CashboxDto;
    const period = (await owner.get(`/cashbox-periods/${box.openPeriod!.id}`)).body;
    expect(period.movements.some((m: { kind: string; refId: string }) => m.kind === 'remittance_reversal' && m.refId === remittance.id)).toBe(true);
  });

  it('refuses to remit more than was counted', async () => {
    const res = await sara.post(`/cashboxes/${loc['CAI-CS']}/close`, { countedCash: '100', remitAmount: '150', destination: 'bank' });
    expect(res.status).toBe(400);
  });
});

describe('four-eyes rule (tenant setting)', () => {
  afterAll(async () => {
    await owner.patch('/settings', { approvals: { fourEyes: false } }).expect(200);
  });

  it('when on, nobody decides their own expense or confirms their own remittance', async () => {
    await owner.patch('/settings', { approvals: { fourEyes: true } }).expect(200);
    await topUp('CAI-CS', 3000);
    const e = await newExpense(owner, '600');
    const req = pending((await owner.get(`/expenses/${e.id}`)).body)!;
    expect(req.ownRequest).toBe(true);
    expect((await owner.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(403)).body.code).toBe('SELF_APPROVAL');
    await karim.post(`/approvals/${req.id}/decide`, { action: 'approve' }).expect(200);
    expect((await owner.get(`/expenses/${e.id}`)).body.status).toBe('paid');

    const expected = await balance('CAI-CS');
    const { remittance } = (
      await owner
        .post(`/cashboxes/${loc['CAI-CS']}/close`, { countedCash: egp(expected), remitAmount: egp(expected), destination: 'bank' })
        .expect(200)
    ).body as { remittance: RemittanceDto };
    const r = pending((await karim.get(`/remittances/${remittance.id}`)).body)!;
    await karim.post(`/approvals/${r.id}/decide`, { action: 'approve' }).expect(200);
    expect((await owner.post(`/remittances/${remittance.id}/confirm`, { receivedAmount: remittance.amount }).expect(403)).body.code).toBe(
      'SELF_APPROVAL',
    );
    await mona.post(`/remittances/${remittance.id}/confirm`, { receivedAmount: remittance.amount }).expect(200);
  });

  it('when off (the default), an approver may still approve a request they submitted', async () => {
    await owner.patch('/settings', { approvals: { fourEyes: false } }).expect(200);
    await topUp('CAI-CS', 1000);
    const e = await newExpense(owner, '550');
    expect(await approveAll(owner, async () => (await owner.get(`/expenses/${e.id}`)).body)).toBeNull();
    expect((await owner.get(`/expenses/${e.id}`)).body.status).toBe('paid');
  });
});

describe('refresh token in an httpOnly cookie (back office)', () => {
  const cookieOf = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('mbr_rt='));

  it('cookie mode: the token never reaches JavaScript and refresh works from the cookie alone', async () => {
    const server = app.getHttpServer();
    const res = await request(server)
      .post('/api/v1/auth/login')
      .set('x-auth-mode', 'cookie')
      .send({ tenant: NILE, email: 'sara.ibrahim@nile-threads.example', password: 'Demo@12345' })
      .expect(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.refreshToken).toBe('');
    const cookie = cookieOf(res)!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    const pair = cookie.split(';')[0]!;

    const refreshed = await request(server).post('/api/v1/auth/refresh').set('cookie', pair).send({}).expect(200);
    expect(refreshed.body.accessToken).toBeTruthy();
    expect(refreshed.body.refreshToken).toBe('');
    const rotated = cookieOf(refreshed)!.split(';')[0]!;
    expect(rotated).not.toBe(pair);

    const out = await request(server).post('/api/v1/auth/logout').set('cookie', rotated).send({});
    expect(out.status).toBeLessThan(300);
    expect(cookieOf(out)).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
    await request(server).post('/api/v1/auth/refresh').set('cookie', rotated).send({}).expect(401);
  });

  it('body mode (the POS) still returns the token in the body', async () => {
    const t = await login(app, NILE, 'omar.hassan@nile-threads.example');
    expect(t.refreshToken.length).toBeGreaterThan(20);
    await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: t.refreshToken }).expect(200);
  });
});
