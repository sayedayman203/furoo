import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { closePeriod, fromMinor, shiftCashToCashbox, toMinor } from '@mbr/shared';
import type { Database } from '../schema';

/**
 * Milestone 4 demo data: branch cashboxes built from the seeded till shifts,
 * remittances in every state, expense categories / limits / expenses and the
 * amount-based approval stages. Everything is derived with the same shared
 * cashbox maths the live service uses, so the ledger always adds up.
 *
 *   CAI-CS   CB closed 8 days ago (remittance received) -> CB closed 2 days ago
 *            with a 150 EGP SHORTAGE (remittance to bank in transit) -> open.
 *   CAI-MAA  CB closed 3 days ago, remittance PENDING APPROVAL -> open.
 *   RUH-NKH  CB closed 4 days ago, received 20 SAR short (discrepancy alert) -> open.
 *   others   one open period with all their shift cash.
 */

const DAY = 86_400_000;

interface ClosePlan {
  daysAgo: number;
  /** counted - expected, major units. */
  variance: number;
  destination: 'head_office' | 'bank';
  remittance: 'received' | 'in_transit' | 'pending_approval';
  receivedShortBy?: number;
}

const CLOSES: Record<string, ClosePlan[]> = {
  'CAI-CS': [
    { daysAgo: 8, variance: 0, destination: 'head_office', remittance: 'received' },
    { daysAgo: 2, variance: -150, destination: 'bank', remittance: 'in_transit' },
  ],
  'CAI-MAA': [{ daysAgo: 3, variance: 0, destination: 'head_office', remittance: 'pending_approval' }],
  'RUH-NKH': [{ daysAgo: 4, variance: 0, destination: 'bank', remittance: 'received', receivedShortBy: 20 }],
};

/** Change kept in the box after a remittance. */
const KEEP: Record<string, number> = { EGP: 500, SAR: 200 };

type ExpenseState = 'paid' | 'pending_approval' | 'returned' | 'rejected' | 'cancelled';
interface ExpensePlan {
  branch: string;
  category: string;
  amount: number;
  description: string;
  payee?: string;
  daysAgo: number;
  state: ExpenseState;
  by: string;
  comment?: string;
}

const EXPENSES: ExpensePlan[] = [
  {
    branch: 'CAI-CS',
    category: 'packaging',
    amount: 450,
    description: 'Shopping bags (500 pcs)',
    payee: 'Al Nour Packaging',
    daysAgo: 11,
    state: 'paid',
    by: 'sara.ibrahim',
  },
  {
    branch: 'CAI-CS',
    category: 'maintenance',
    amount: 1200,
    description: 'Fitting room AC service',
    payee: 'Cool Air Services',
    daysAgo: 5,
    state: 'paid',
    by: 'sara.ibrahim',
  },
  {
    branch: 'CAI-CS',
    category: 'cleaning',
    amount: 320,
    description: 'Cleaning supplies for the week',
    daysAgo: 1,
    state: 'paid',
    by: 'sara.ibrahim',
  },
  {
    branch: 'CAI-CS',
    category: 'maintenance',
    amount: 2600,
    description: 'Window display glass repair',
    payee: 'Cairo Glass Works',
    daysAgo: 0,
    state: 'pending_approval',
    by: 'sara.ibrahim',
  },
  {
    branch: 'CAI-CS',
    category: 'hospitality',
    amount: 750,
    description: 'Staff iftar - inventory night',
    daysAgo: 1,
    state: 'returned',
    by: 'sara.ibrahim',
    comment: 'Please attach the restaurant receipt',
  },
  {
    branch: 'CAI-CS',
    category: 'transport',
    amount: 900,
    description: 'Taxi for stock pickup from WH-OCT',
    daysAgo: 3,
    state: 'rejected',
    by: 'sara.ibrahim',
    comment: 'Transfers travel with the warehouse van',
  },
  { branch: 'CAI-MAA', category: 'utilities', amount: 600, description: 'Prepaid electricity top-up', daysAgo: 2, state: 'paid', by: 'owner' },
  {
    branch: 'CAI-MAA',
    category: 'maintenance',
    amount: 850,
    description: 'Shelving bracket repair',
    daysAgo: 0,
    state: 'pending_approval',
    by: 'owner',
  },
  { branch: 'CAI-HEL', category: 'packaging', amount: 140, description: 'Receipt printer paper', daysAgo: 2, state: 'cancelled', by: 'owner' },
  { branch: 'RUH-NKH', category: 'cleaning', amount: 85, description: 'Cleaning supplies', daysAgo: 6, state: 'paid', by: 'fahad.alotaibi' },
  {
    branch: 'RUH-NKH',
    category: 'maintenance',
    amount: 240,
    description: 'Display lighting replacement',
    daysAgo: 1,
    state: 'pending_approval',
    by: 'fahad.alotaibi',
  },
];

const CATEGORIES = [
  { key: 'cleaning', nameEn: 'Cleaning & supplies', nameAr: 'نظافة ومستلزمات' },
  { key: 'packaging', nameEn: 'Bags & packaging', nameAr: 'أكياس وتغليف' },
  { key: 'maintenance', nameEn: 'Maintenance', nameAr: 'صيانة' },
  { key: 'transport', nameEn: 'Transport & delivery', nameAr: 'نقل وتوصيل' },
  { key: 'utilities', nameEn: 'Utilities', nameAr: 'كهرباء ومياه' },
  { key: 'hospitality', nameEn: 'Hospitality', nameAr: 'ضيافة' },
];

const LIMITS: Record<string, { perExpense: string; monthly: string }> = {
  'CAI-CS': { perExpense: '2000', monthly: '8000' },
  'CAI-MAA': { perExpense: '1500', monthly: '6000' },
  'RUH-NKH': { perExpense: '500', monthly: '2000' },
};

export async function seedCash(db: Kysely<Database>, tenantId: string, now = new Date()): Promise<void> {
  const locs = await db.selectFrom('locations').select(['id', 'code', 'type', 'currency']).where('tenantId', '=', tenantId).execute();
  const byCode = new Map(locs.map((l) => [l.code, l]));
  const users = new Map(
    (await db.selectFrom('users').select(['id', 'email']).where('tenantId', '=', tenantId).execute()).map((u) => [u.email.split('@')[0]!, u.id]),
  );
  const user = (n: string) => users.get(n)!;
  const ownerRole = (
    await db.selectFrom('roles').select('id').where('tenantId', '=', tenantId).where('isSystem', '=', true).executeTakeFirstOrThrow()
  ).id;
  const counters: Record<string, number> = {};
  const num = (prefix: string, counter: string) => {
    counters[counter] = (counters[counter] ?? 0) + 1;
    return `${prefix}-${String(counters[counter]).padStart(6, '0')}`;
  };
  const ago = (days: number, hours = 0) => new Date(now.getTime() - days * DAY - hours * 3_600_000);

  // ---------------------------------------------------------------- approval stages (amount thresholds)
  const stageDefs = [
    {
      process: 'expense',
      stageNo: 1,
      nameEn: 'Supervisor approval (EGP 500+)',
      nameAr: 'اعتماد المشرف (500 ج.م فأكثر)',
      permissionCode: 'expenses.approve',
      side: 'location',
      minQty: null,
      minValue: '500',
      valueCurrency: 'EGP',
      roleId: null,
    },
    {
      process: 'expense',
      stageNo: 2,
      nameEn: 'Supervisor approval (SAR 100+)',
      nameAr: 'اعتماد المشرف (100 ر.س فأكثر)',
      permissionCode: 'expenses.approve',
      side: 'location',
      minQty: null,
      minValue: '100',
      valueCurrency: 'SAR',
      roleId: null,
    },
    {
      process: 'expense',
      stageNo: 3,
      nameEn: 'Owner sign-off (EGP 5,000+)',
      nameAr: 'اعتماد المالك (5000 ج.م فأكثر)',
      permissionCode: 'expenses.approve',
      side: 'location',
      minQty: null,
      minValue: '5000',
      valueCurrency: 'EGP',
      roleId: ownerRole,
    },
    {
      process: 'remittance',
      stageNo: 1,
      nameEn: 'Area supervisor approval',
      nameAr: 'اعتماد مشرف المنطقة',
      permissionCode: 'cashbox.approve',
      side: 'location',
      minQty: null,
      minValue: null,
      valueCurrency: null,
      roleId: null,
    },
  ];
  await db
    .insertInto('workflowStages')
    .values(stageDefs.map((s) => ({ tenantId, ...s })))
    .execute();

  async function approval(p: {
    process: 'expense' | 'remittance';
    documentId: string;
    documentNumber: string;
    locationId: string;
    stageNos: number[];
    status: 'pending' | 'approved' | 'rejected' | 'returned';
    amount: string;
    currency: string;
    summary: string;
    requestedBy: string;
    at: Date;
    decisions: { stageNo: number; action: 'approve' | 'reject' | 'return'; actor: string; comment?: string; at: Date }[];
  }) {
    const id = randomUUID();
    const decided = p.decisions.filter((d) => d.action === 'approve').length;
    await db
      .insertInto('approvalRequests')
      .values({
        tenantId,
        id,
        process: p.process,
        documentId: p.documentId,
        documentNumber: p.documentNumber,
        locationId: p.locationId,
        status: p.status,
        currentStage: p.status === 'pending' ? decided + 1 : p.status === 'approved' ? p.stageNos.length : decided + 1,
        stageCount: p.stageNos.length,
        qty: 0,
        amount: p.amount,
        currency: p.currency,
        summary: p.summary,
        requestedBy: p.requestedBy,
        createdAt: p.at,
        decidedAt: p.status === 'pending' ? null : (p.decisions.at(-1)?.at ?? p.at),
      })
      .execute();
    if (p.stageNos.length) {
      await db
        .insertInto('approvalRequestStages')
        .values(
          p.stageNos.map((stageNo, i) => {
            const def = stageDefs.find((d) => d.process === p.process && d.stageNo === stageNo)!;
            return {
              tenantId,
              requestId: id,
              stageNo: i + 1,
              nameEn: def.nameEn,
              nameAr: def.nameAr,
              permissionCode: def.permissionCode,
              roleId: def.roleId,
              locationId: p.locationId,
            };
          }),
        )
        .execute();
    }
    await db
      .insertInto('approvalActions')
      .values([
        { tenantId, requestId: id, stageNo: null, action: 'submit' as const, actorId: p.requestedBy, comment: null, createdAt: p.at },
        ...(p.stageNos.length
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
      ])
      .execute();
  }

  // ---------------------------------------------------------------- categories + limits
  const catIds = new Map<string, string>();
  for (const c of CATEGORIES) {
    const r = await db
      .insertInto('expenseCategories')
      .values({ tenantId, nameEn: c.nameEn, nameAr: c.nameAr })
      .returning('id')
      .executeTakeFirstOrThrow();
    catIds.set(c.key, r.id);
  }
  for (const [code, l] of Object.entries(LIMITS)) {
    await db
      .insertInto('expenseLimits')
      .values({ tenantId, locationId: byCode.get(code)!.id, perExpense: l.perExpense, monthly: l.monthly })
      .execute();
  }

  // ---------------------------------------------------------------- cashboxes
  const shifts = await db
    .selectFrom('shifts')
    .select(['id', 'locationId', 'openingFloat', 'countedCash', 'closedBy', 'closedAt'])
    .where('tenantId', '=', tenantId)
    .where('status', '=', 'closed')
    .orderBy('closedAt')
    .execute();

  for (const branch of locs.filter((l) => l.type === 'branch' && l.currency)) {
    const currency = branch.currency!;
    const branchShifts = shifts.filter((s) => s.locationId === branch.id);
    const expenses = EXPENSES.filter((e) => e.branch === branch.code);
    if (!branchShifts.length && !expenses.length) continue;
    const plans = [...(CLOSES[branch.code] ?? [])].sort((a, b) => b.daysAgo - a.daysAgo);
    const manager = branch.code === 'CAI-CS' ? user('sara.ibrahim') : branch.code === 'RUH-NKH' ? user('fahad.alotaibi') : user('owner');

    // Events in time order: shift inflows and paid expenses.
    type Ev = { at: Date; kind: 'shift'; shift: (typeof branchShifts)[number] } | { at: Date; kind: 'expense'; plan: ExpensePlan };
    const events: Ev[] = [
      ...branchShifts.map((s) => ({ at: s.closedAt!, kind: 'shift' as const, shift: s })),
      ...expenses.map((e) => ({ at: ago(e.daysAgo, 1), kind: 'expense' as const, plan: e })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());

    let openedAt = ago(15);
    let opening = '0';
    let period = await open(openedAt, opening);
    let balance = 0;
    let ei = 0;

    async function open(at: Date, amount: string) {
      const id = randomUUID();
      const number = num('CB', 'doc.cashbox_period');
      await db
        .insertInto('cashboxPeriods')
        .values({ tenantId, id, number, locationId: branch.id, currency, openingBalance: amount, openedAt: at, createdAt: at })
        .execute();
      await db
        .insertInto('cashboxMovements')
        .values({ tenantId, periodId: id, locationId: branch.id, currency, kind: 'opening', amount, userId: manager, createdAt: at })
        .execute();
      return { id, number };
    }
    async function move(
      kind: 'shift_close' | 'expense' | 'count_variance' | 'remittance',
      amount: string,
      at: Date,
      ref?: { type: string; id: string },
      note?: string | null,
      userId = manager,
    ) {
      await db
        .insertInto('cashboxMovements')
        .values({
          tenantId,
          periodId: period.id,
          locationId: branch.id,
          currency,
          kind,
          amount,
          refType: ref?.type ?? null,
          refId: ref?.id ?? null,
          note: note ?? null,
          userId,
          createdAt: at,
        })
        .execute();
      balance += toMinor(amount, currency);
    }
    balance = toMinor(opening, currency);

    const runUntil = async (until: Date) => {
      while (ei < events.length && events[ei]!.at < until) {
        const ev = events[ei++]!;
        if (ev.kind === 'shift') {
          const s = ev.shift;
          await move(
            'shift_close',
            shiftCashToCashbox(s.countedCash!, s.openingFloat, currency),
            s.closedAt!,
            { type: 'shift', id: s.id },
            null,
            s.closedBy ?? manager,
          );
        } else {
          await expense(ev.plan, ev.at);
        }
      }
    };

    async function expense(e: ExpensePlan, at: Date) {
      const id = randomUUID();
      const number = num('EX', 'doc.expense');
      const amount = fromMinor(toMinor(e.amount, currency), currency);
      const limit = LIMITS[e.branch];
      const overPer = !!limit && e.amount > Number(limit.perExpense);
      const stageNos = stageDefs
        .filter((d) => d.process === 'expense' && d.valueCurrency === currency && e.amount >= Number(d.minValue))
        .map((d) => d.stageNo);
      const by = user(e.by);
      const karim = user('karim.fathy');
      const approver = currency === 'SAR' ? user('mona.adel') : karim;
      const decidedAt = new Date(at.getTime() + 2 * 3_600_000);
      const paid = e.state === 'paid';
      await db
        .insertInto('expenses')
        .values({
          tenantId,
          id,
          number,
          locationId: branch.id,
          categoryId: catIds.get(e.category)!,
          currency,
          amount,
          description: e.description,
          payee: e.payee ?? null,
          spentOn: new Date(at.getTime() + 2 * 3_600_000).toISOString().slice(0, 10),
          status: e.state,
          overPerExpense: overPer,
          overMonthly: false,
          paidAt: paid ? decidedAt : null,
          periodId: paid ? period.id : null,
          requestedBy: by,
          createdAt: at,
          updatedAt: e.state === 'pending_approval' ? at : decidedAt,
        })
        .execute();
      const summary = `${branch.code}: ${amount} ${currency} - ${e.description}`;
      if (e.state === 'cancelled') {
        await approval({
          process: 'expense',
          documentId: id,
          documentNumber: number,
          locationId: branch.id,
          stageNos,
          status: 'pending',
          amount,
          currency,
          summary,
          requestedBy: by,
          at,
          decisions: [],
        });
        const req = await db
          .updateTable('approvalRequests')
          .set({ status: 'cancelled', decidedAt: decidedAt })
          .where('tenantId', '=', tenantId)
          .where('documentId', '=', id)
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('approvalActions')
          .values({
            tenantId,
            requestId: req.id,
            stageNo: null,
            action: 'cancel',
            actorId: by,
            comment: 'Bought by head office',
            createdAt: decidedAt,
          })
          .execute();
        return;
      }
      const decisions =
        e.state === 'pending_approval'
          ? []
          : e.state === 'paid'
            ? stageNos.map((_, i) => ({ stageNo: i + 1, action: 'approve' as const, actor: approver, at: decidedAt }))
            : [
                {
                  stageNo: 1,
                  action: (e.state === 'returned' ? 'return' : 'reject') as 'return' | 'reject',
                  actor: approver,
                  comment: e.comment,
                  at: decidedAt,
                },
              ];
      const status = e.state === 'pending_approval' ? 'pending' : e.state === 'paid' ? 'approved' : e.state === 'returned' ? 'returned' : 'rejected';
      await approval({
        process: 'expense',
        documentId: id,
        documentNumber: number,
        locationId: branch.id,
        stageNos,
        status,
        amount,
        currency,
        summary,
        requestedBy: by,
        at,
        decisions,
      });
      if (overPer && e.state === 'pending_approval') {
        await db
          .insertInto('posAlerts')
          .values({
            tenantId,
            locationId: branch.id,
            deviceId: null,
            type: 'expense_over_limit',
            refType: 'expense',
            refId: id,
            details: JSON.stringify({ number, amount, currency, overPerExpense: true, overMonthly: false, perExpense: limit!.perExpense }),
            createdAt: at,
          })
          .execute();
      }
      if (paid) await move('expense', fromMinor(-toMinor(amount, currency), currency), decidedAt, { type: 'expense', id }, number);
    }

    for (const plan of plans) {
      const closedAt = ago(plan.daysAgo, -2); // two hours after that day's shift closed
      await runUntil(closedAt);
      const expected = fromMinor(balance, currency);
      const counted = fromMinor(balance + toMinor(plan.variance, currency), currency);
      const remit = fromMinor(Math.max(0, balance + toMinor(plan.variance, currency) - toMinor(KEEP[currency] ?? 0, currency)), currency);
      const math = closePeriod({ expected, counted, remit, currency });
      const remId = randomUUID();
      const remNumber = num('RM', 'doc.remittance');
      const note = plan.variance < 0 ? 'Counted twice - short' : null;
      if (toMinor(math.variance, currency) !== 0) await move('count_variance', math.variance, closedAt, undefined, note);
      await move('remittance', fromMinor(-toMinor(math.remitted, currency), currency), closedAt, { type: 'remittance', id: remId }, remNumber);
      await db
        .updateTable('cashboxPeriods')
        .set({
          status: 'closed',
          closedAt,
          closedBy: manager,
          expectedCash: math.expected,
          countedCash: math.counted,
          variance: math.variance,
          remitted: math.remitted,
          carriedOver: math.carriedOver,
          note,
        })
        .where('tenantId', '=', tenantId)
        .where('id', '=', period.id)
        .execute();
      const receivedAt = new Date(closedAt.getTime() + 20 * 3_600_000);
      const receivedAmount =
        plan.remittance === 'received' ? fromMinor(toMinor(math.remitted, currency) - toMinor(plan.receivedShortBy ?? 0, currency), currency) : null;
      await db
        .insertInto('remittances')
        .values({
          tenantId,
          id: remId,
          number: remNumber,
          locationId: branch.id,
          periodId: period.id,
          currency,
          amount: math.remitted,
          destination: plan.destination,
          reference: plan.destination === 'bank' ? `DEP-${branch.code}-${plan.daysAgo}` : null,
          note,
          status: plan.remittance,
          receivedAmount,
          receivedBy: receivedAmount ? user('mona.adel') : null,
          receivedAt: receivedAmount ? receivedAt : null,
          receivedNote: plan.receivedShortBy ? 'Bank deposit slip shows less' : null,
          requestedBy: manager,
          createdAt: closedAt,
          updatedAt: receivedAmount ? receivedAt : closedAt,
        })
        .execute();
      const approver = currency === 'SAR' ? user('mona.adel') : user('karim.fathy');
      await approval({
        process: 'remittance',
        documentId: remId,
        documentNumber: remNumber,
        locationId: branch.id,
        stageNos: [1],
        status: plan.remittance === 'pending_approval' ? 'pending' : 'approved',
        amount: math.remitted,
        currency,
        summary: `${branch.code} → ${plan.destination === 'bank' ? 'bank' : 'HQ'}: ${math.remitted} ${currency}`,
        requestedBy: manager,
        at: closedAt,
        decisions:
          plan.remittance === 'pending_approval'
            ? []
            : [{ stageNo: 1, action: 'approve', actor: approver, at: new Date(closedAt.getTime() + 3_600_000) }],
      });
      if (toMinor(math.variance, currency) < 0) {
        await db
          .insertInto('posAlerts')
          .values({
            tenantId,
            locationId: branch.id,
            deviceId: null,
            type: 'cashbox_shortage',
            refType: 'cashbox_period',
            refId: period.id,
            details: JSON.stringify({ number: period.number, expected: math.expected, counted: math.counted, variance: math.variance, currency }),
            createdAt: closedAt,
          })
          .execute();
      }
      if (plan.receivedShortBy) {
        await db
          .insertInto('posAlerts')
          .values({
            tenantId,
            locationId: branch.id,
            deviceId: null,
            type: 'remittance_discrepancy',
            refType: 'remittance',
            refId: remId,
            details: JSON.stringify({
              number: remNumber,
              amount: math.remitted,
              receivedAmount,
              difference: fromMinor(-toMinor(plan.receivedShortBy, currency), currency),
              currency,
            }),
            createdAt: receivedAt,
          })
          .execute();
      }
      openedAt = closedAt;
      opening = math.carriedOver;
      period = await open(openedAt, opening);
      balance = toMinor(opening, currency);
    }
    await runUntil(new Date(now.getTime() + DAY));
  }

  for (const [name, value] of Object.entries(counters)) {
    await db
      .insertInto('tenantCounters')
      .values({ tenantId, name, value: String(value) } as never)
      .onConflict((oc) => oc.columns(['tenantId', 'name']).doUpdateSet({ value: String(value) } as never))
      .execute();
  }
}
