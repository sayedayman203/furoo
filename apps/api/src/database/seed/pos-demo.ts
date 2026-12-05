import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { computeTotals, fromMinor, summariseShift, toMinor, type PaymentMethod } from '@mbr/shared';
import type { Database } from '../schema';

/**
 * Opening stock and a few days of till history for the demo, so the back
 * office has something to show. Written directly through the platform
 * connection with the same shared pricing and shift maths the live sync uses.
 */

const HOUR = 3_600_000;

/** Small deterministic PRNG: the demo looks the same on every reset. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export async function seedOpeningStock(db: Kysely<Database>, tenantId: string): Promise<void> {
  const rand = rng(7);
  const locations = await db.selectFrom('locations').select(['id', 'type']).where('tenantId', '=', tenantId).orderBy('code').execute();
  const variants = await db.selectFrom('productVariants').select('id').where('tenantId', '=', tenantId).orderBy('sku').execute();
  const levels = locations.flatMap((l) =>
    variants.map((v) => ({
      tenantId,
      locationId: l.id,
      variantId: v.id,
      // Warehouses hold bulk; branches a handful, some sizes sold out.
      // (M4: +8 on stocked branch lines so two weeks of demo trading don't empty the shelves.)
      onHand: l.type === 'warehouse' ? 30 + Math.floor(rand() * 60) : rand() < 0.12 ? 0 : 9 + Math.floor(rand() * 9),
    })),
  );
  for (let i = 0; i < levels.length; i += 500) {
    const chunk = levels.slice(i, i + 500);
    await db.insertInto('stockLevels').values(chunk).execute();
    const moves = chunk
      .filter((l) => l.onHand > 0)
      .map((l) => ({ tenantId, locationId: l.locationId, variantId: l.variantId, qty: l.onHand, reason: 'opening' as const }));
    if (moves.length) await db.insertInto('stockMovements').values(moves).execute();
  }
}

interface TillPlan {
  branch: string;
  name: string;
  cashier: string;
  /** Hours since the till last synced (drives the health badge). */
  lastSyncHoursAgo: number;
  pendingCount: number;
  /** Closed shifts, one per day going back from yesterday. */
  closedShifts: number;
  /** Whether a shift is open right now (today's trading). */
  openShift: boolean;
  /** Variance per closed shift index, in major units (counted - expected). */
  variances?: Record<number, number>;
}

const NILE_TILLS: TillPlan[] = [
  // Two weeks of trading at the busiest branches gives the owner dashboard (M4) a real
  // "today vs yesterday vs same day last week" and a 14-day trend.
  {
    branch: 'CAI-CS',
    name: 'Front counter',
    cashier: 'omar.hassan@nile-threads.example',
    lastSyncHoursAgo: 0.05,
    pendingCount: 0,
    closedShifts: 10,
    openShift: true,
    variances: { 8: -35 },
  },
  {
    branch: 'CAI-MAA',
    name: 'Main till',
    cashier: 'karim.fathy@nile-threads.example',
    lastSyncHoursAgo: 0.2,
    pendingCount: 0,
    closedShifts: 10,
    openShift: true,
    variances: { 9: 10 },
  },
  {
    branch: 'CAI-HEL',
    name: 'Main till',
    cashier: 'karim.fathy@nile-threads.example',
    lastSyncHoursAgo: 0.3,
    pendingCount: 0,
    closedShifts: 8,
    openShift: true,
  },
  {
    branch: 'ALX-SS',
    name: 'Main till',
    cashier: 'owner@nile-threads.example',
    lastSyncHoursAgo: 0.5,
    pendingCount: 0,
    closedShifts: 8,
    openShift: true,
  },
  {
    branch: 'RUH-NKH',
    name: 'Main till',
    cashier: 'fahad.alotaibi@nile-threads.example',
    lastSyncHoursAgo: 30,
    pendingCount: 7,
    closedShifts: 9,
    openShift: false,
  },
  {
    branch: 'JED-RSM',
    name: 'Main till',
    cashier: 'owner@nile-threads.example',
    lastSyncHoursAgo: 80,
    pendingCount: 23,
    closedShifts: 1,
    openShift: false,
  },
  {
    branch: 'DMM-SHT',
    name: 'Main till',
    cashier: 'owner@nile-threads.example',
    lastSyncHoursAgo: 0.4,
    pendingCount: 0,
    closedShifts: 8,
    openShift: true,
  },
];

interface DemoLine {
  id: string;
  variantId: string;
  qty: number;
  unitPrice: string;
  discountPct: number;
  originalLineId?: string;
}

const CUSTOMERS = [
  { name: 'Hana Mostafa', mobile: '01001234567' },
  { name: 'Khaled Samir', mobile: '01112223344' },
  { name: 'Noura Al-Harbi', mobile: '0501234567' },
];

export async function seedPosHistory(db: Kysely<Database>, tenantId: string, now = new Date()): Promise<void> {
  const rand = rng(42);
  const loc = new Map(
    (await db.selectFrom('locations').select(['id', 'code', 'currency']).where('tenantId', '=', tenantId).execute()).map((l) => [l.code, l]),
  );
  const users = new Map(
    (await db.selectFrom('users').select(['id', 'email']).where('tenantId', '=', tenantId).execute()).map((u) => [u.email, u.id]),
  );
  const owner = (await db.selectFrom('users').select('id').where('tenantId', '=', tenantId).orderBy('createdAt').executeTakeFirstOrThrow()).id;

  const customerIds: string[] = [];
  for (const c of CUSTOMERS) {
    const id = randomUUID();
    await db
      .insertInto('customers')
      .values({ tenantId, id, ...c })
      .execute();
    customerIds.push(id);
  }

  for (const plan of NILE_TILLS) {
    const branch = loc.get(plan.branch);
    if (!branch?.currency) continue;
    const currency = branch.currency;
    const cashierId = users.get(plan.cashier) ?? owner;
    const deviceId = randomUUID();
    const deviceCode = `${plan.branch}-01`;
    const lastSyncAt = new Date(now.getTime() - plan.lastSyncHoursAgo * HOUR);
    await db
      .insertInto('posDevices')
      .values({
        tenantId,
        id: deviceId,
        locationId: branch.id,
        code: deviceCode,
        name: plan.name,
        registeredBy: owner,
        appVersion: '0.2.0',
        lastSyncAt,
        pendingCount: plan.pendingCount,
        oldestPendingAt: plan.pendingCount ? new Date(lastSyncAt.getTime() + 0.5 * HOUR) : null,
      })
      .execute();
    await db
      .insertInto('tenantCounters')
      .values({ tenantId, name: `pos_device:${branch.id}`, value: 1 })
      .execute();

    const stock = await db
      .selectFrom('stockLevels as s')
      .innerJoin('productVariants as v', 'v.id', 's.variantId')
      .innerJoin('variantPrices as vp', 'vp.variantId', 'v.id')
      .innerJoin('priceLists as pl', (j) => j.onRef('pl.id', '=', 'vp.priceListId').on('pl.currency', '=', currency))
      .innerJoin('products as p', 'p.id', 'v.productId')
      .select(['v.id', 'vp.price', 'p.maxDiscountPct', 's.onHand'])
      .where('s.tenantId', '=', tenantId)
      .where('s.locationId', '=', branch.id)
      .where('s.onHand', '>', 2)
      .orderBy('v.sku')
      .execute();
    if (!stock.length) continue;
    const left = new Map(stock.map((v) => [v.id, v.onHand]));

    let receiptSeq = 0;
    let syncSeq = 0;
    const days = plan.closedShifts + (plan.openShift ? 1 : 0);
    // Tills that went offline stopped syncing at lastSyncAt; their history ends there.
    const end = plan.openShift ? now : lastSyncAt;

    for (let d = days - 1; d >= 0; d--) {
      const isOpen = plan.openShift && d === 0;
      const openedAt = new Date(end.getTime() - d * 24 * HOUR - (isOpen ? 4 : 11) * HOUR);
      const closedAt = isOpen ? null : new Date(openedAt.getTime() + 9 * HOUR);
      const shiftId = randomUUID();
      const openingFloat = currency === 'SAR' ? '300.00' : '1000.00';
      await db
        .insertInto('shifts')
        .values({ tenantId, id: shiftId, locationId: branch.id, deviceId, currency, openedBy: cashierId, openedAt, openingFloat, syncedAt: openedAt })
        .execute();

      const payments: { method: PaymentMethod; amount: string }[] = [];
      const sold: { saleId: string; receiptNo: string; lineId: string; variantId: string; price: string; occurredAt: Date }[] = [];
      const count = isOpen ? 6 : 9 + Math.floor(rand() * 5);
      const span = (closedAt ?? now).getTime() - openedAt.getTime();

      for (let i = 0; i < count; i++) {
        const occurredAt = new Date(openedAt.getTime() + ((i + 0.5) / count) * span * 0.95);
        const items = 1 + Math.floor(rand() * 3);
        // Two weeks of history must not oversell a branch: keep 2+ units of whatever is picked so the M3 documents still find stock.
        let lines: DemoLine[] = [];
        for (let k = 0; k < items; k++) {
          const start = Math.floor(rand() * stock.length);
          const qty = rand() < 0.15 ? 2 : 1;
          let v: (typeof stock)[number] | undefined;
          for (let j = 0; j < stock.length && !v; j++) {
            const c = stock[(start + j) % stock.length]!;
            if ((left.get(c.id) ?? 0) >= qty + 2 && !lines.some((l) => l.variantId === c.id)) v = c;
          }
          if (!v) continue;
          left.set(v.id, left.get(v.id)! - qty);
          const max = Number(v.maxDiscountPct);
          const discountPct = rand() < 0.25 && max > 0 ? Math.min(max, 10) : 0;
          lines.push({ id: randomUUID(), variantId: v.id, qty, unitPrice: v.price, discountPct });
        }
        if (!lines.length) continue;

        // One return and one exchange on the oldest closed shift, against its first sales.
        let kind: 'sale' | 'return' | 'exchange' = 'sale';
        let originalSaleId: string | null = null;
        if (!isOpen && d === days - 1 && i === count - 2 && sold[0]) {
          kind = 'return';
          const o = sold[0];
          originalSaleId = o.saleId;
          lines = [{ id: randomUUID(), variantId: o.variantId, qty: -1, unitPrice: o.price, discountPct: 0, originalLineId: o.lineId }];
        } else if (!isOpen && d === days - 1 && i === count - 1 && sold[1]) {
          kind = 'exchange';
          const o = sold[1];
          originalSaleId = o.saleId;
          const v = stock[(stock.findIndex((s) => s.id === o.variantId) + 1) % stock.length]!;
          lines = [
            { id: randomUUID(), variantId: o.variantId, qty: -1, unitPrice: o.price, discountPct: 0, originalLineId: o.lineId },
            { id: randomUUID(), variantId: v.id, qty: 1, unitPrice: v.price, discountPct: 0 },
          ];
        }

        const totals = computeTotals(lines, currency);
        const totalMinor = toMinor(totals.total, currency);
        const r = rand();
        const method: PaymentMethod = totalMinor <= 0 || r < 0.55 ? 'cash' : r < 0.85 ? 'card' : 'ewallet';
        const salePayments = totalMinor === 0 ? [] : [{ method, amount: totals.total }];
        payments.push(...salePayments);

        const saleId = randomUUID();
        const receiptNo = `${deviceCode}-${String(++receiptSeq).padStart(5, '0')}`;
        await db
          .insertInto('sales')
          .values({
            tenantId,
            id: saleId,
            receiptNo,
            kind,
            locationId: branch.id,
            deviceId,
            shiftId,
            cashierId,
            customerId: rand() < 0.3 ? customerIds[Math.floor(rand() * customerIds.length)]! : null,
            originalSaleId,
            currency,
            subtotal: totals.subtotal,
            discountTotal: totals.discountTotal,
            total: totals.total,
            occurredAt,
            syncedAt: new Date(occurredAt.getTime() + 60_000),
          })
          .execute();
        await db
          .insertInto('saleLines')
          .values(
            lines.map((l, n) => ({
              tenantId,
              id: l.id,
              saleId,
              lineNo: n + 1,
              variantId: l.variantId,
              qty: l.qty,
              unitPrice: l.unitPrice,
              discountPct: l.discountPct,
              discountAmount: totals.lines[n]!.discountAmount,
              lineTotal: totals.lines[n]!.lineTotal,
              originalLineId: l.originalLineId ?? null,
            })),
          )
          .execute();
        if (salePayments.length) {
          await db
            .insertInto('salePayments')
            .values(salePayments.map((p, n) => ({ tenantId, saleId, seq: n + 1, method: p.method, amount: p.amount, tendered: null })))
            .execute();
        }
        for (const l of lines) {
          await db
            .insertInto('stockMovements')
            .values({ tenantId, locationId: branch.id, variantId: l.variantId, qty: -l.qty, reason: kind, refType: 'sale', refId: saleId })
            .execute();
          await sql`update stock_levels set on_hand = on_hand - ${l.qty} where tenant_id = ${tenantId} and location_id = ${branch.id} and variant_id = ${l.variantId}`.execute(
            db,
          );
        }
        if (kind === 'sale')
          sold.push({ saleId, receiptNo, lineId: lines[0]!.id, variantId: lines[0]!.variantId, price: lines[0]!.unitPrice, occurredAt });
        syncSeq++;
      }

      if (closedAt) {
        const expected = summariseShift(openingFloat, payments, null, currency).expectedCash;
        const varianceMajor = plan.variances?.[days - 1 - d] ?? 0;
        const counted = fromMinor(toMinor(expected, currency) + toMinor(varianceMajor, currency), currency);
        const s = summariseShift(openingFloat, payments, counted, currency);
        await db
          .updateTable('shifts')
          .set({
            status: 'closed',
            closedBy: cashierId,
            closedAt,
            countedCash: s.countedCash,
            expectedCash: s.expectedCash,
            variance: s.variance,
            closeNote: varianceMajor < 0 ? 'Short at close; checked twice' : null,
          })
          .where('tenantId', '=', tenantId)
          .where('id', '=', shiftId)
          .execute();
        if (varianceMajor !== 0) {
          await db
            .insertInto('posAlerts')
            .values({
              tenantId,
              locationId: branch.id,
              deviceId,
              type: 'shift_variance',
              refType: 'shift',
              refId: shiftId,
              details: JSON.stringify({ expectedCash: s.expectedCash, countedCash: s.countedCash, variance: s.variance, currency }),
              createdAt: closedAt,
            })
            .execute();
        }
      }
    }
    await db
      .updateTable('posDevices')
      .set({ lastSeq: String(syncSeq + days * 2) })
      .where('tenantId', '=', tenantId)
      .where('id', '=', deviceId)
      .execute();

    // No offline alert is seeded: the server raises it when the till next syncs;
    // until then the till's health badge (computed from last_sync_at) shows it.
  }
}
