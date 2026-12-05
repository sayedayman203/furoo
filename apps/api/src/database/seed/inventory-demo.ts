import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { MovementReason } from '@mbr/shared';
import type { Database } from '../schema';

/**
 * M3 demo data for Nile Threads: suppliers, purchase orders and receipts, a
 * manufacture stock-in, approval workflows, transfers in every interesting
 * state (incl. waiting for the area supervisor), a held reservation and stock
 * counts with variance. Every stock change is written as a movement AND
 * applied to stock_levels, so the ledger reconciles exactly.
 */

const HOUR = 3_600_000;
const ago = (h: number) => new Date(Date.now() - h * HOUR);

export async function seedInventory(db: Kysely<Database>, tenantId: string): Promise<void> {
  const locs = new Map(
    (await db.selectFrom('locations').select(['id', 'code']).where('tenantId', '=', tenantId).execute()).map((l) => [l.code, l.id]),
  );
  const users = new Map(
    (await db.selectFrom('users').select(['id', 'email']).where('tenantId', '=', tenantId).execute()).map((u) => [u.email.split('@')[0]!, u.id]),
  );
  const loc = (code: string) => locs.get(code)!;
  const user = (name: string) => users.get(name)!;
  const ownerRole = (
    await db.selectFrom('roles').select('id').where('tenantId', '=', tenantId).where('isSystem', '=', true).executeTakeFirstOrThrow()
  ).id;

  const variantRows = await db
    .selectFrom('productVariants as v')
    .innerJoin('products as p', 'p.id', 'v.productId')
    .select(['v.id', 'v.sku', 'p.code'])
    .where('v.tenantId', '=', tenantId)
    .orderBy('v.sku')
    .execute();
  const levels = await db.selectFrom('stockLevels').select(['locationId', 'variantId', 'onHand']).where('tenantId', '=', tenantId).execute();
  const onHand = new Map(levels.map((l) => [`${l.locationId}:${l.variantId}`, l.onHand]));
  /** Variants with at least `min` units at a location (deterministic pick). */
  const stocked = (code: string, min: number, n: number, skip = 0) =>
    variantRows.filter((v) => (onHand.get(`${loc(code)}:${v.id}`) ?? 0) >= min).slice(skip, skip + n);

  const counters: Record<string, number> = {};
  const num = (prefix: string, counter: string) => {
    counters[counter] = (counters[counter] ?? 0) + 1;
    return `${prefix}-${String(counters[counter]).padStart(6, '0')}`;
  };

  async function move(
    locationId: string,
    variantId: string,
    qty: number,
    reason: MovementReason,
    refType: string,
    refId: string,
    at: Date,
    userId: string | null,
    bucket: 'on_hand' | 'reserved' = 'on_hand',
  ) {
    await db
      .insertInto('stockMovements')
      .values({ tenantId, locationId, variantId, qty, reason, bucket, refType, refId, userId, createdAt: at } as never)
      .execute();
    const dOn = bucket === 'on_hand' ? qty : 0;
    const dRes = bucket === 'reserved' ? qty : 0;
    await sql`
      insert into stock_levels (tenant_id, location_id, variant_id, on_hand, reserved) values (${tenantId}, ${locationId}, ${variantId}, ${dOn}, ${dRes})
      on conflict (tenant_id, location_id, variant_id) do update set on_hand = stock_levels.on_hand + ${dOn}, reserved = stock_levels.reserved + ${dRes}`.execute(
      db,
    );
    const k = `${locationId}:${variantId}`;
    if (bucket === 'on_hand') onHand.set(k, (onHand.get(k) ?? 0) + qty);
  }

  // ---------------------------------------------------------------- workflows (SRS 3.3 acceptance example)
  const stages = [
    {
      process: 'transfer',
      stageNo: 1,
      nameEn: 'Area supervisor approval',
      nameAr: 'اعتماد مشرف المنطقة',
      permissionCode: 'transfers.approve',
      side: 'destination',
      minQty: null,
      roleId: null,
    },
    {
      process: 'transfer',
      stageNo: 2,
      nameEn: 'Head office approval (20+ units)',
      nameAr: 'اعتماد الإدارة (20 قطعة فأكثر)',
      permissionCode: 'transfers.approve',
      side: 'source',
      minQty: 20,
      roleId: ownerRole,
    },
    {
      process: 'reservation',
      stageNo: 1,
      nameEn: 'Holding branch approval',
      nameAr: 'موافقة الفرع المحتفظ بالقطعة',
      permissionCode: 'transfers.approve',
      side: 'source',
      minQty: null,
      roleId: null,
    },
    {
      process: 'stock_count',
      stageNo: 1,
      nameEn: 'Supervisor review',
      nameAr: 'مراجعة المشرف',
      permissionCode: 'stock_counts.approve',
      side: 'location',
      minQty: null,
      roleId: null,
    },
    {
      process: 'stock_count',
      stageNo: 2,
      nameEn: 'Owner sign-off (10+ units variance)',
      nameAr: 'اعتماد المالك (فرق 10 قطع فأكثر)',
      permissionCode: 'stock_counts.approve',
      side: 'location',
      minQty: 10,
      roleId: ownerRole,
    },
  ];
  await db
    .insertInto('workflowStages')
    .values(stages.map((s) => ({ tenantId, ...s, minValue: null, valueCurrency: null })))
    .execute();

  /** An approval round with its snapshot stages and history. */
  async function approval(p: {
    process: string;
    documentId: string;
    documentNumber: string;
    homeLocationId: string;
    stages: { stageNo: number; locationId: string }[];
    status: 'pending' | 'approved' | 'rejected' | 'returned';
    currentStage: number;
    qty: number;
    summary: string;
    requestedBy: string;
    at: Date;
    decisions: { stageNo: number; action: 'approve' | 'reject' | 'return'; actor: string; comment?: string; at: Date }[];
  }) {
    const id = randomUUID();
    const last = p.decisions.at(-1);
    await db
      .insertInto('approvalRequests')
      .values({
        tenantId,
        id,
        process: p.process,
        documentId: p.documentId,
        documentNumber: p.documentNumber,
        locationId: p.homeLocationId,
        status: p.status,
        currentStage: p.currentStage,
        stageCount: p.stages.length,
        qty: p.qty,
        summary: p.summary,
        requestedBy: p.requestedBy,
        createdAt: p.at,
        decidedAt: p.status === 'pending' ? null : (last?.at ?? p.at),
      })
      .execute();
    if (p.stages.length) {
      await db
        .insertInto('approvalRequestStages')
        .values(
          p.stages.map((s) => {
            const def = stages.find((d) => d.process === p.process && d.stageNo === s.stageNo)!;
            return {
              tenantId,
              requestId: id,
              stageNo: s.stageNo,
              nameEn: def.nameEn,
              nameAr: def.nameAr,
              permissionCode: def.permissionCode,
              roleId: def.roleId,
              locationId: s.locationId,
            };
          }),
        )
        .execute();
    }
    const actions = [
      { tenantId, requestId: id, stageNo: null, action: 'submit' as const, actorId: p.requestedBy, comment: null, createdAt: p.at },
      ...(p.stages.length
        ? []
        : [
            {
              tenantId,
              requestId: id,
              stageNo: null,
              action: 'auto_approve' as const,
              actorId: null,
              comment: 'No approval stage applies',
              createdAt: p.at,
            },
          ]),
      ...p.decisions.map((d) => ({
        tenantId,
        requestId: id,
        stageNo: d.stageNo,
        action: d.action,
        actorId: d.actor,
        comment: d.comment ?? null,
        createdAt: d.at,
      })),
    ];
    await db.insertInto('approvalActions').values(actions).execute();
  }

  // ---------------------------------------------------------------- suppliers + purchasing
  const suppliers = [
    { code: 'DELTA-TEX', name: 'Delta Textiles Co.', phone: '+20 2 2345 6789', email: 'sales@delta-textiles.example' },
    { code: 'ALX-DENIM', name: 'Alexandria Denim Mills', phone: '+20 3 456 7788', email: 'orders@alexdenim.example' },
    { code: 'RUH-FAB', name: 'Riyadh Fabrics Trading', phone: '+966 11 234 5678', email: 'info@riyadhfabrics.example' },
  ];
  const supplierIds = new Map<string, string>();
  for (const s of suppliers) {
    const id = randomUUID();
    supplierIds.set(s.code, id);
    await db
      .insertInto('suppliers')
      .values({ tenantId, id, ...s })
      .execute();
  }

  const whOct = loc('WH-OCT');
  const youssef = user('youssef.nabil');
  const owner = user('owner');

  // PO-1: ordered 9 days ago, received in two goes (second short, then closed): a receipt discrepancy.
  const po1Lines = variantRows
    .slice(0, 4)
    .map((v, i) => ({ variantId: v.id, qtyOrdered: [60, 40, 40, 24][i]!, unitCost: ['145.000', '145.000', '210.000', '320.000'][i]! }));
  const po1 = randomUUID();
  const po1No = num('PO', 'doc.purchase_order');
  await db
    .insertInto('purchaseOrders')
    .values({
      tenantId,
      id: po1,
      number: po1No,
      supplierId: supplierIds.get('DELTA-TEX')!,
      locationId: whOct,
      currency: 'EGP',
      status: 'received',
      note: 'Summer restock',
      createdBy: youssef,
      createdAt: ago(24 * 9),
    } as never)
    .execute();
  const received1 = [60, 40, 0, 24];
  const received2 = [0, 0, 36, 0];
  await db
    .insertInto('purchaseOrderLines')
    .values(po1Lines.map((l, i) => ({ tenantId, poId: po1, lineNo: i + 1, ...l, qtyReceived: received1[i]! + received2[i]! })))
    .execute();
  for (const [round, qtys, h, inv] of [
    [1, received1, 24 * 7, 'INV-55120'],
    [2, received2, 24 * 4, 'INV-55187'],
  ] as const) {
    const gr = randomUUID();
    const grNo = num('GR', 'doc.goods_receipt');
    await db
      .insertInto('goodsReceipts')
      .values({
        tenantId,
        id: gr,
        number: grNo,
        kind: 'purchase',
        purchaseOrderId: po1,
        supplierId: supplierIds.get('DELTA-TEX')!,
        locationId: whOct,
        currency: 'EGP',
        invoiceNo: inv,
        receivedBy: youssef,
        receivedAt: ago(h),
      })
      .execute();
    let lineNo = 0;
    for (let i = 0; i < po1Lines.length; i++) {
      const q = qtys[i]!;
      if (round === 2 && q === 0) continue;
      const expected = round === 1 ? po1Lines[i]!.qtyOrdered : po1Lines[i]!.qtyOrdered - received1[i]!;
      await db
        .insertInto('goodsReceiptLines')
        .values({
          tenantId,
          receiptId: gr,
          lineNo: ++lineNo,
          variantId: po1Lines[i]!.variantId,
          qty: q,
          qtyExpected: expected,
          unitCost: po1Lines[i]!.unitCost,
        })
        .execute();
      if (q > 0) await move(whOct, po1Lines[i]!.variantId, q, 'purchase_receipt', 'goods_receipt', gr, ago(h), youssef);
    }
  }
  await db
    .insertInto('posAlerts')
    .values({
      tenantId,
      locationId: whOct,
      type: 'receipt_discrepancy',
      refType: 'purchase_order',
      refId: po1,
      details: JSON.stringify({
        number: po1No,
        receiptNumber: 'GR-000002',
        lines: [{ variantId: po1Lines[2]!.variantId, ordered: 40, received: 36, difference: -4 }],
      }),
      createdAt: ago(24 * 4),
    })
    .execute();
  await db
    .insertInto('supplierPayments')
    .values({
      tenantId,
      supplierId: supplierIds.get('DELTA-TEX')!,
      currency: 'EGP',
      amount: '15000',
      paidAt: ago(24 * 3)
        .toISOString()
        .slice(0, 10),
      reference: 'Bank transfer 88213',
      recordedBy: owner,
    })
    .execute();

  // PO-2: open order from the denim mill.
  const po2 = randomUUID();
  await db
    .insertInto('purchaseOrders')
    .values({
      tenantId,
      id: po2,
      number: num('PO', 'doc.purchase_order'),
      supplierId: supplierIds.get('ALX-DENIM')!,
      locationId: whOct,
      currency: 'EGP',
      status: 'ordered',
      expectedAt: ago(-24 * 5)
        .toISOString()
        .slice(0, 10),
      createdBy: youssef,
      createdAt: ago(30),
    } as never)
    .execute();
  await db
    .insertInto('purchaseOrderLines')
    .values(variantRows.slice(10, 13).map((v, i) => ({ tenantId, poId: po2, lineNo: i + 1, variantId: v.id, qtyOrdered: 50, unitCost: '260.000' })))
    .execute();

  // Manufacture stock-in into the main warehouse.
  const mfg = randomUUID();
  await db
    .insertInto('goodsReceipts')
    .values({
      tenantId,
      id: mfg,
      number: num('GR', 'doc.goods_receipt'),
      kind: 'manufacture',
      locationId: whOct,
      note: 'Workshop batch #14',
      receivedBy: youssef,
      receivedAt: ago(26),
    })
    .execute();
  const mfgLines = variantRows.slice(20, 23);
  for (let i = 0; i < mfgLines.length; i++) {
    await db
      .insertInto('goodsReceiptLines')
      .values({ tenantId, receiptId: mfg, lineNo: i + 1, variantId: mfgLines[i]!.id, qty: 30 })
      .execute();
    await move(whOct, mfgLines[i]!.id, 30, 'manufacture_receipt', 'goods_receipt', mfg, ago(26), youssef);
  }

  // ---------------------------------------------------------------- transfers
  const karim = user('karim.fathy');
  const sara = user('sara.ibrahim');
  const fahad = user('fahad.alotaibi');

  async function transfer(p: {
    from: string;
    to: string;
    lines: { variantId: string; req: number; disp?: number; recv?: number }[];
    status: 'draft' | 'pending_approval' | 'returned' | 'approved' | 'in_transit' | 'received';
    requestedBy: string;
    hoursAgo: number;
    note?: string;
    reservationId?: string;
    discrepancy?: boolean;
  }) {
    const id = randomUUID();
    const number = num('TR', 'doc.transfer');
    const dispatched = p.status === 'in_transit' || p.status === 'received';
    await db
      .insertInto('transfers')
      .values({
        tenantId,
        id,
        number,
        sourceLocationId: loc(p.from),
        destinationLocationId: loc(p.to),
        status: p.status,
        reservationId: p.reservationId ?? null,
        note: p.note ?? null,
        hasDiscrepancy: p.discrepancy ?? false,
        requestedBy: p.requestedBy,
        createdAt: ago(p.hoursAgo),
        approvedAt: ['approved', 'in_transit', 'received'].includes(p.status) ? ago(p.hoursAgo - 2) : null,
        dispatchedAt: dispatched ? ago(p.hoursAgo - 4) : null,
        dispatchedBy: dispatched ? (p.from.startsWith('WH-OCT') ? youssef : owner) : null,
        receivedAt: p.status === 'received' ? ago(p.hoursAgo - 20) : null,
        receivedBy: p.status === 'received' ? p.requestedBy : null,
      })
      .execute();
    await db
      .insertInto('transferLines')
      .values(
        p.lines.map((l, i) => ({
          tenantId,
          transferId: id,
          lineNo: i + 1,
          variantId: l.variantId,
          qtyRequested: l.req,
          qtyDispatched: dispatched ? (l.disp ?? l.req) : 0,
          qtyReceived: p.status === 'received' ? (l.recv ?? l.disp ?? l.req) : 0,
        })),
      )
      .execute();
    if (dispatched)
      for (const l of p.lines)
        await move(
          loc(p.from),
          l.variantId,
          -(l.disp ?? l.req),
          'transfer_out',
          'transfer',
          id,
          ago(p.hoursAgo - 4),
          p.from === 'WH-OCT' ? youssef : owner,
        );
    if (p.status === 'received')
      for (const l of p.lines)
        if ((l.recv ?? l.disp ?? l.req) > 0)
          await move(loc(p.to), l.variantId, l.recv ?? l.disp ?? l.req, 'transfer_in', 'transfer', id, ago(p.hoursAgo - 20), p.requestedBy);
    return { id, number, qty: p.lines.reduce((s, l) => s + l.req, 0) };
  }

  // TR-1: received complete (WH-OCT -> CAI-CS), approved by the supervisor.
  const t1Lines = stocked('WH-OCT', 30, 3).map((v) => ({ variantId: v.id, req: 6 }));
  const t1 = await transfer({
    from: 'WH-OCT',
    to: 'CAI-CS',
    lines: t1Lines,
    status: 'received',
    requestedBy: sara,
    hoursAgo: 72,
    note: 'Weekend top-up',
  });
  await approval({
    process: 'transfer',
    documentId: t1.id,
    documentNumber: t1.number,
    homeLocationId: whOct,
    stages: [{ stageNo: 1, locationId: loc('CAI-CS') }],
    status: 'approved',
    currentStage: 1,
    qty: t1.qty,
    summary: 'WH-OCT → CAI-CS',
    requestedBy: sara,
    at: ago(72),
    decisions: [{ stageNo: 1, action: 'approve', actor: karim, at: ago(70) }],
  });

  // TR-2: on the road (WH-OCT -> CAI-MAA), 2 stages (20+ units).
  const t2Lines = stocked('WH-OCT', 30, 2, 3).map((v) => ({ variantId: v.id, req: 12 }));
  const t2 = await transfer({ from: 'WH-OCT', to: 'CAI-MAA', lines: t2Lines, status: 'in_transit', requestedBy: karim, hoursAgo: 10 });
  await approval({
    process: 'transfer',
    documentId: t2.id,
    documentNumber: t2.number,
    homeLocationId: whOct,
    stages: [
      { stageNo: 1, locationId: loc('CAI-MAA') },
      { stageNo: 2, locationId: whOct },
    ],
    status: 'approved',
    currentStage: 2,
    qty: t2.qty,
    summary: 'WH-OCT → CAI-MAA',
    requestedBy: karim,
    at: ago(10),
    decisions: [
      { stageNo: 1, action: 'approve', actor: karim, at: ago(9.5) },
      { stageNo: 2, action: 'approve', actor: owner, at: ago(8) },
    ],
  });

  // TR-3: waiting for the area supervisor (stage 1 of 2): shows in Karim's inbox.
  const t3Lines = stocked('WH-OCT', 30, 3, 5).map((v, i) => ({ variantId: v.id, req: [10, 8, 7][i]! }));
  const t3 = await transfer({
    from: 'WH-OCT',
    to: 'CAI-HEL',
    lines: t3Lines,
    status: 'pending_approval',
    requestedBy: youssef,
    hoursAgo: 3,
    note: 'New collection launch',
  });
  await approval({
    process: 'transfer',
    documentId: t3.id,
    documentNumber: t3.number,
    homeLocationId: whOct,
    stages: [
      { stageNo: 1, locationId: loc('CAI-HEL') },
      { stageNo: 2, locationId: whOct },
    ],
    status: 'pending',
    currentStage: 1,
    qty: t3.qty,
    summary: 'WH-OCT → CAI-HEL',
    requestedBy: youssef,
    at: ago(3),
    decisions: [],
  });

  // TR-4: branch-to-branch, waiting (single stage).
  const t4Lines = stocked('CAI-MAA', 4, 2).map((v) => ({ variantId: v.id, req: 2 }));
  const t4 = await transfer({
    from: 'CAI-MAA',
    to: 'CAI-CS',
    lines: t4Lines,
    status: 'pending_approval',
    requestedBy: sara,
    hoursAgo: 1.5,
    note: 'Sizes missing for display',
  });
  await approval({
    process: 'transfer',
    documentId: t4.id,
    documentNumber: t4.number,
    homeLocationId: loc('CAI-MAA'),
    stages: [{ stageNo: 1, locationId: loc('CAI-CS') }],
    status: 'pending',
    currentStage: 1,
    qty: t4.qty,
    summary: 'CAI-MAA → CAI-CS',
    requestedBy: sara,
    at: ago(1.5),
    decisions: [],
  });

  // TR-5: Riyadh, received with a discrepancy (2 units short) -> alert.
  const t5Lines = stocked('WH-RUH', 30, 2).map((v, i) => ({ variantId: v.id, req: 8, recv: i === 0 ? 6 : 8 }));
  const t5 = await transfer({
    from: 'WH-RUH',
    to: 'RUH-NKH',
    lines: t5Lines,
    status: 'received',
    requestedBy: fahad,
    hoursAgo: 50,
    discrepancy: true,
  });
  await approval({
    process: 'transfer',
    documentId: t5.id,
    documentNumber: t5.number,
    homeLocationId: loc('WH-RUH'),
    stages: [{ stageNo: 1, locationId: loc('RUH-NKH') }],
    status: 'approved',
    currentStage: 1,
    qty: t5.qty,
    summary: 'WH-RUH → RUH-NKH',
    requestedBy: fahad,
    at: ago(50),
    decisions: [{ stageNo: 1, action: 'approve', actor: owner, at: ago(49) }],
  });
  await db
    .insertInto('posAlerts')
    .values({
      tenantId,
      locationId: loc('RUH-NKH'),
      type: 'transfer_discrepancy',
      refType: 'transfer',
      refId: t5.id,
      details: JSON.stringify({
        number: t5.number,
        sourceLocationId: loc('WH-RUH'),
        lines: [{ variantId: t5Lines[0]!.variantId, dispatched: 8, received: 6, difference: -2 }],
        note: 'Carton damaged',
      }),
      createdAt: ago(30),
    })
    .execute();

  // TR-6: returned for correction by the supervisor.
  const t6Lines = stocked('CAI-HEL', 5, 1).map((v) => ({ variantId: v.id, req: 15 }));
  const t6 = await transfer({ from: 'CAI-HEL', to: 'CAI-CS', lines: t6Lines, status: 'returned', requestedBy: sara, hoursAgo: 20 });
  await approval({
    process: 'transfer',
    documentId: t6.id,
    documentNumber: t6.number,
    homeLocationId: loc('CAI-HEL'),
    stages: [{ stageNo: 1, locationId: loc('CAI-CS') }],
    status: 'returned',
    currentStage: 1,
    qty: t6.qty,
    summary: 'CAI-HEL → CAI-CS',
    requestedBy: sara,
    at: ago(20),
    decisions: [{ stageNo: 1, action: 'return', actor: karim, comment: 'Heliopolis only has a few left, request 3 instead', at: ago(18) }],
  });

  // ---------------------------------------------------------------- reservations
  async function customer(name: string, mobile: string) {
    const c = await db.selectFrom('customers').select('id').where('tenantId', '=', tenantId).where('mobile', '=', mobile).executeTakeFirst();
    if (c) return c.id;
    const id = randomUUID();
    await db.insertInto('customers').values({ tenantId, id, name, mobile }).execute();
    return id;
  }
  // RS-1: approved -> held at Maadi for a City Stars customer, with its fulfilment transfer.
  const rsVariant = stocked('CAI-MAA', 3, 1, 4)[0]!;
  const rs1 = randomUUID();
  const rs1No = num('RS', 'doc.reservation');
  await db
    .insertInto('reservations')
    .values({
      tenantId,
      id: rs1,
      number: rs1No,
      sourceLocationId: loc('CAI-MAA'),
      requestingLocationId: loc('CAI-CS'),
      variantId: rsVariant.id,
      qty: 1,
      customerId: await customer('Hana Mostafa', '01001234567'),
      status: 'held',
      expiresAt: ago(-40),
      note: 'Customer will collect Thursday',
      requestedBy: sara,
      createdAt: ago(8),
    })
    .execute();
  await approval({
    process: 'reservation',
    documentId: rs1,
    documentNumber: rs1No,
    homeLocationId: loc('CAI-CS'),
    stages: [{ stageNo: 1, locationId: loc('CAI-MAA') }],
    status: 'approved',
    currentStage: 1,
    qty: 1,
    summary: 'CAI-MAA → CAI-CS',
    requestedBy: sara,
    at: ago(8),
    decisions: [{ stageNo: 1, action: 'approve', actor: karim, at: ago(7.5) }],
  });
  await move(loc('CAI-MAA'), rsVariant.id, 1, 'reservation_hold', 'reservation', rs1, ago(7.5), karim, 'reserved');
  await transfer({
    from: 'CAI-MAA',
    to: 'CAI-CS',
    lines: [{ variantId: rsVariant.id, req: 1 }],
    status: 'approved',
    requestedBy: sara,
    hoursAgo: 7.5,
    reservationId: rs1,
    note: `Reservation ${rs1No}`,
  });

  // RS-2: waiting for Heliopolis to approve.
  const rs2Variant = stocked('CAI-HEL', 2, 1, 2)[0]!;
  const rs2 = randomUUID();
  const rs2No = num('RS', 'doc.reservation');
  await db
    .insertInto('reservations')
    .values({
      tenantId,
      id: rs2,
      number: rs2No,
      sourceLocationId: loc('CAI-HEL'),
      requestingLocationId: loc('CAI-CS'),
      variantId: rs2Variant.id,
      qty: 1,
      customerId: await customer('Mariam Youssef', '01223456789'),
      requestedBy: sara,
      createdAt: ago(0.7),
    })
    .execute();
  await approval({
    process: 'reservation',
    documentId: rs2,
    documentNumber: rs2No,
    homeLocationId: loc('CAI-CS'),
    stages: [{ stageNo: 1, locationId: loc('CAI-HEL') }],
    status: 'pending',
    currentStage: 1,
    qty: 1,
    summary: 'CAI-HEL → CAI-CS',
    requestedBy: sara,
    at: ago(0.7),
    decisions: [],
  });

  // ---------------------------------------------------------------- stock counts
  async function count(p: {
    code: string;
    status: 'approved' | 'pending_approval';
    startedBy: string;
    hoursAgo: number;
    lines: { variantId: string; delta: number }[];
    note: string;
    approver?: string;
  }) {
    const id = randomUUID();
    const number = num('SC', 'doc.stock_count');
    await db
      .insertInto('stockCounts')
      .values({
        tenantId,
        id,
        number,
        locationId: loc(p.code),
        scope: 'partial',
        status: p.status,
        note: p.note,
        startedBy: p.startedBy,
        createdAt: ago(p.hoursAgo),
        submittedAt: ago(p.hoursAgo - 1),
        decidedAt: p.status === 'approved' ? ago(p.hoursAgo - 3) : null,
      })
      .execute();
    for (const l of p.lines) {
      const book = onHand.get(`${loc(p.code)}:${l.variantId}`) ?? 0;
      await db
        .insertInto('stockCountLines')
        .values({ tenantId, countId: id, variantId: l.variantId, countedQty: Math.max(0, book + l.delta), bookQty: book })
        .execute();
      if (p.status === 'approved' && l.delta !== 0)
        await move(
          loc(p.code),
          l.variantId,
          Math.max(0, book + l.delta) - book,
          'count_adjustment',
          'stock_count',
          id,
          ago(p.hoursAgo - 3),
          p.approver ?? null,
        );
    }
    const abs = p.lines.reduce((s, l) => s + Math.abs(l.delta), 0);
    const surplus = p.lines.filter((l) => l.delta > 0).reduce((s, l) => s + l.delta, 0);
    const stagesFor = abs >= 10 ? [1, 2] : [1];
    await approval({
      process: 'stock_count',
      documentId: id,
      documentNumber: number,
      homeLocationId: loc(p.code),
      stages: stagesFor.map((stageNo) => ({ stageNo, locationId: loc(p.code) })),
      status: p.status === 'approved' ? 'approved' : 'pending',
      currentStage: 1,
      qty: abs,
      summary: `${p.code}: +${surplus} / -${abs - surplus}`,
      requestedBy: p.startedBy,
      at: ago(p.hoursAgo - 1),
      decisions:
        p.status === 'approved' ? [{ stageNo: 1, action: 'approve', actor: p.approver!, comment: 'Recount confirmed', at: ago(p.hoursAgo - 3) }] : [],
    });
  }
  // SC-1: City Stars shelf count, approved, posted (2 short, 1 surplus).
  const sc1 = stocked('CAI-CS', 3, 8, 1);
  await count({
    code: 'CAI-CS',
    status: 'approved',
    startedBy: sara,
    hoursAgo: 30,
    approver: karim,
    note: 'Monthly count - denim wall',
    lines: sc1.map((v, i) => ({ variantId: v.id, delta: i === 1 ? -2 : i === 4 ? 1 : i === 6 ? -1 : 0 })),
  });
  // SC-2: Heliopolis, waiting for the supervisor.
  const sc2 = stocked('CAI-HEL', 2, 10, 3);
  await count({
    code: 'CAI-HEL',
    status: 'pending_approval',
    startedBy: karim,
    hoursAgo: 5,
    note: 'Spot check - tops',
    lines: sc2.map((v, i) => ({ variantId: v.id, delta: i === 0 ? -3 : i === 3 ? 2 : i === 7 ? -1 : 0 })),
  });

  // Document counters continue after the seeded documents.
  for (const [name, value] of Object.entries(counters)) {
    await db
      .insertInto('tenantCounters')
      .values({ tenantId, name, value: String(value) } as never)
      .onConflict((oc) => oc.columns(['tenantId', 'name']).doUpdateSet({ value: String(value) } as never))
      .execute();
  }
}
