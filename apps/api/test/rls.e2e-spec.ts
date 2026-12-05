/**
 * Row-Level Security, proven against a real PostgreSQL server.
 *
 * These tests connect as the same RLS-enforced role the API uses and run
 * deliberately careless queries - no tenant WHERE clause at all - to show that
 * isolation is a database guarantee (SRS FR-TEN-01/02), not a coding convention.
 */
import { Kysely, sql } from 'kysely';
import { DatabaseError } from 'pg';
import { createKysely } from '../src/database/create-kysely';
import type { Database } from '../src/database/schema';
import { platformDb, resetAndSeed } from './helpers';

let app: Kysely<Database>; // RLS-enforced role, like the API
let platform: Kysely<Database>; // BYPASSRLS, for fixtures/assertions
let tenantA: string;
let tenantB: string;
let tenantTables: string[];

/** Runs `fn` exactly the way TenantDb.run does for every API request. */
function asTenant<T>(tenantId: string, fn: (trx: Kysely<Database>) => Promise<T>): Promise<T> {
  return app.transaction().execute(async (trx) => {
    await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(trx);
    return fn(trx);
  });
}

async function pgError(p: Promise<unknown>): Promise<DatabaseError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof DatabaseError) return err;
    throw err;
  }
  throw new Error('expected the database to reject the statement');
}

beforeAll(async () => {
  await resetAndSeed();
  app = createKysely(process.env.DATABASE_URL!, 2);
  platform = platformDb();
  const tenants = await platform.selectFrom('tenants').select(['id', 'slug']).execute();
  tenantA = tenants.find((t) => t.slug === 'nile-threads')!.id;
  tenantB = tenants.find((t) => t.slug === 'bayt-alazyaa')!.id;

  const { rows } = await sql<{ table: string }>`
    select c.table_name as table from information_schema.columns c
    join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
    where c.table_schema = 'public' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE'
    order by 1`.execute(platform);
  tenantTables = rows.map((r) => r.table);
});

afterAll(async () => {
  await app?.destroy();
  await platform?.destroy();
});

describe('Row-Level Security', () => {
  it('the API role cannot bypass RLS', async () => {
    const { rows } = await sql<{ rolbypassrls: boolean; rolsuper: boolean }>`
      select rolbypassrls, rolsuper from pg_roles where rolname = current_user`.execute(app);
    expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it('every table with a tenant_id has RLS enabled AND forced (guards future migrations)', async () => {
    expect(tenantTables.length).toBeGreaterThanOrEqual(35);
    const { rows } = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relname = any(${tenantTables}) and relkind = 'r'`.execute(platform);
    const unprotected = rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.relname);
    expect(unprotected).toEqual([]);
  });

  it('fails closed: with no tenant context every tenant table is empty', async () => {
    for (const table of tenantTables) {
      const { rows } = await sql<{ n: string }>`select count(*)::text as n from ${sql.table(table)}`.execute(app);
      expect({ table, n: rows[0]!.n }).toEqual({ table, n: '0' });
    }
  });

  it('a query that forgets the tenant WHERE clause still returns only the current tenant', async () => {
    const [aProducts, bProducts, allProducts] = await Promise.all([
      asTenant(tenantA, (db) => db.selectFrom('products').select(['tenantId', 'code']).execute()),
      asTenant(tenantB, (db) => db.selectFrom('products').select(['tenantId', 'code']).execute()),
      platform.selectFrom('products').select('tenantId').execute(),
    ]);
    expect(aProducts.length).toBe(10);
    expect(bProducts.length).toBe(2);
    expect(allProducts.length).toBe(12);
    expect(aProducts.every((p) => p.tenantId === tenantA)).toBe(true);
    expect(bProducts.every((p) => p.tenantId === tenantB)).toBe(true);
    // Both tenants own a product coded POLO-01 without colliding (FR-TEN-03).
    expect(aProducts.some((p) => p.code === 'POLO-01') && bProducts.some((p) => p.code === 'POLO-01')).toBe(true);
  });

  it('no table leaks a single row of another tenant', async () => {
    await asTenant(tenantB, async (db) => {
      for (const table of tenantTables) {
        const { rows } = await sql<{ n: string }>`
          select count(*)::text as n from ${sql.table(table)} where tenant_id <> ${tenantB}`.execute(db);
        expect({ table, foreign: rows[0]!.n }).toEqual({ table, foreign: '0' });
      }
    });
  });

  it('another tenant cannot even see that a row exists when looking it up by id', async () => {
    const victim = await platform.selectFrom('users').select('id').where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const found = await asTenant(tenantB, (db) => db.selectFrom('users').selectAll().where('id', '=', victim.id).execute());
    expect(found).toEqual([]);
  });

  it('cross-tenant UPDATE and DELETE affect zero rows', async () => {
    const victim = await platform.selectFrom('products').select(['id', 'nameEn']).where('tenantId', '=', tenantA).executeTakeFirstOrThrow();

    const [updated, deleted] = await asTenant(tenantB, async (db) => [
      await db.updateTable('products').set({ nameEn: 'hacked' }).where('id', '=', victim.id).executeTakeFirst(),
      await db.deleteFrom('products').where('id', '=', victim.id).executeTakeFirst(),
    ]);
    expect(updated.numUpdatedRows).toBe(0n);
    expect(deleted.numDeletedRows).toBe(0n);

    const after = await platform.selectFrom('products').select('nameEn').where('id', '=', victim.id).executeTakeFirstOrThrow();
    expect(after.nameEn).toBe(victim.nameEn);
  });

  it('cannot INSERT a row stamped with another tenant id (WITH CHECK)', async () => {
    const err = await pgError(
      asTenant(tenantB, (db) =>
        db.insertInto('locations').values({ tenantId: tenantA, type: 'warehouse', code: 'EVIL', nameEn: 'x', nameAr: 'x' }).execute(),
      ),
    );
    expect(err.code).toBe('42501');
    expect(err.message).toMatch(/row-level security/);
  });

  it('cannot move an own row into another tenant (UPDATE tenant_id)', async () => {
    const own = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantB).executeTakeFirstOrThrow();
    const err = await pgError(asTenant(tenantB, (db) => db.updateTable('locations').set({ tenantId: tenantA }).where('id', '=', own.id).execute()));
    expect(err.code).toBe('42501');
  });

  it('composite foreign keys stop an own row from referencing another tenant row', async () => {
    // FK checks bypass RLS, so without (tenant_id, id) keys this would link
    // tenant B's assignment to tenant A's branch.
    const foreignBranch = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const ownAssignment = await platform.selectFrom('roleAssignments').select('id').where('tenantId', '=', tenantB).executeTakeFirstOrThrow();
    const err = await pgError(
      asTenant(tenantB, (db) =>
        db
          .insertInto('roleAssignmentLocations')
          .values({ tenantId: tenantB, assignmentId: ownAssignment.id, locationId: foreignBranch.id })
          .execute(),
      ),
    );
    expect(err.code).toBe('23503');
  });

  it('the tenant setting is transaction-local and never leaks to the next request on a pooled connection', async () => {
    await asTenant(tenantA, (db) => db.selectFrom('users').select('id').execute());
    // Same pool, no context: must see nothing again.
    const rows = await app.selectFrom('users').select('id').execute();
    expect(rows).toEqual([]);
    const { rows: setting } = await sql<{ v: string | null }>`select current_setting('app.tenant_id', true) as v`.execute(app);
    expect(setting[0]!.v ?? '').toBe('');
  });

  it('a tenant sees only its own tenant row and none of the others', async () => {
    const rows = await asTenant(tenantB, (db) => db.selectFrom('tenants').select('slug').execute());
    expect(rows).toEqual([{ slug: 'bayt-alazyaa' }]);
  });

  it('the audit log is append-only for the API role', async () => {
    await asTenant(tenantA, (db) =>
      db.insertInto('auditLogs').values({ tenantId: tenantA, action: 'test.event', entityType: 'test', before: null, after: null }).execute(),
    );
    const upd = await pgError(asTenant(tenantA, (db) => db.updateTable('auditLogs').set({ action: 'tampered' }).execute()));
    const del = await pgError(asTenant(tenantA, (db) => db.deleteFrom('auditLogs').execute()));
    expect(upd.code).toBe('42501');
    expect(del.code).toBe('42501');
  });

  it('the plan and permission catalogues are read-only for the API role', async () => {
    const err = await pgError(asTenant(tenantB, (db) => db.updateTable('plans').set({ maxBranches: 999 }).execute()));
    expect(err.code).toBe('42501');
  });
});

describe('Row-Level Security - till data (M2)', () => {
  const POS_TABLES = [
    'stock_levels',
    'stock_movements',
    'pos_devices',
    'customers',
    'shifts',
    'sales',
    'sale_lines',
    'sale_payments',
    'sync_events',
    'pos_alerts',
  ];

  it('covers every M2 table', () => {
    expect(tenantTables).toEqual(expect.arrayContaining(POS_TABLES));
  });

  it('a tenant reading tills, shifts and sales without a WHERE sees only its own rows', async () => {
    const [own, other] = await Promise.all([
      asTenant(tenantA, (db) => db.selectFrom('sales').select('tenantId').execute()),
      asTenant(tenantB, (db) => db.selectFrom('sales').select('tenantId').execute()),
    ]);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((r) => r.tenantId === tenantA)).toBe(true);
    expect(other).toEqual([]);
  });

  it('another tenant cannot look up a sale or a till by id', async () => {
    const sale = await platform.selectFrom('sales').select(['id', 'deviceId']).where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const [s, d] = await asTenant(tenantB, async (db) => [
      await db.selectFrom('sales').select('id').where('id', '=', sale.id).execute(),
      await db.selectFrom('posDevices').select('id').where('id', '=', sale.deviceId).execute(),
    ]);
    expect(s).toEqual([]);
    expect(d).toEqual([]);
  });

  it('sales, lines, payments, stock movements and the sync ledger are append-only', async () => {
    for (const table of ['sales', 'sale_lines', 'sale_payments', 'stock_movements', 'sync_events']) {
      const upd = await pgError(asTenant(tenantA, (db) => sql`update ${sql.table(table)} set tenant_id = tenant_id`.execute(db)));
      const del = await pgError(asTenant(tenantA, (db) => sql`delete from ${sql.table(table)}`.execute(db)));
      expect({ table, upd: upd.code, del: del.code }).toEqual({ table, upd: '42501', del: '42501' });
    }
  });

  it("cannot record a sale against another tenant's till and shift (composite FKs)", async () => {
    const foreign = await platform
      .selectFrom('shifts')
      .select(['id', 'deviceId', 'locationId'])
      .where('tenantId', '=', tenantA)
      .executeTakeFirstOrThrow();
    const ownUser = await platform.selectFrom('users').select('id').where('tenantId', '=', tenantB).executeTakeFirstOrThrow();
    const err = await pgError(
      asTenant(tenantB, (db) =>
        db
          .insertInto('sales')
          .values({
            tenantId: tenantB,
            id: crypto.randomUUID(),
            receiptNo: 'EVIL-1',
            kind: 'sale',
            locationId: foreign.locationId,
            deviceId: foreign.deviceId,
            shiftId: foreign.id,
            cashierId: ownUser.id,
            currency: 'SAR',
            subtotal: '1',
            discountTotal: '0',
            total: '1',
            occurredAt: new Date(),
          })
          .execute(),
      ),
    );
    expect(err.code).toBe('23503');
  });

  it("cannot add stock for another tenant's product variant", async () => {
    const ownBranch = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantB).executeTakeFirstOrThrow();
    const foreignVariant = await platform.selectFrom('productVariants').select('id').where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const err = await pgError(
      asTenant(tenantB, (db) =>
        db.insertInto('stockLevels').values({ tenantId: tenantB, locationId: ownBranch.id, variantId: foreignVariant.id, onHand: 5 }).execute(),
      ),
    );
    expect(err.code).toBe('23503');
  });

  it('cannot plant an alert or a customer in another tenant (WITH CHECK)', async () => {
    const foreignBranch = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const a = await pgError(
      asTenant(tenantB, (db) =>
        db.insertInto('posAlerts').values({ tenantId: tenantA, locationId: foreignBranch.id, type: 'negative_stock', details: '{}' }).execute(),
      ),
    );
    const c = await pgError(
      asTenant(tenantB, (db) =>
        db.insertInto('customers').values({ tenantId: tenantA, id: crypto.randomUUID(), name: 'x', mobile: '0100000000' }).execute(),
      ),
    );
    expect(a.code).toBe('42501');
    expect(c.code).toBe('42501');
  });
});

describe('Row-Level Security - inventory (M3)', () => {
  const M3_TABLES = [
    'suppliers',
    'purchase_orders',
    'purchase_order_lines',
    'goods_receipts',
    'goods_receipt_lines',
    'supplier_payments',
    'workflow_stages',
    'approval_requests',
    'approval_request_stages',
    'approval_actions',
    'reservations',
    'transfers',
    'transfer_lines',
    'stock_counts',
    'stock_count_lines',
  ];

  it('covers every M3 table, each with RLS forced', async () => {
    expect(tenantTables).toEqual(expect.arrayContaining(M3_TABLES));
    const { rows } = await sql<{ relname: string; forced: boolean }>`
      select relname, relforcerowsecurity as forced from pg_class where relname in (${sql.join(M3_TABLES)}) and relrowsecurity`.execute(platform);
    expect(
      rows
        .filter((r) => r.forced)
        .map((r) => r.relname)
        .sort(),
    ).toEqual([...M3_TABLES].sort());
  });

  it('every M3 table is seeded for one tenant and invisible to the other', async () => {
    for (const table of M3_TABLES) {
      const own = await asTenant(tenantA, (db) => sql<{ n: string }>`select count(*) as n from ${sql.table(table)}`.execute(db));
      const other = await asTenant(tenantB, (db) =>
        sql<{ n: string }>`select count(*) as n from ${sql.table(table)} where tenant_id = ${tenantA}`.execute(db),
      );
      expect({ table, own: Number(own.rows[0]!.n) > 0, other: Number(other.rows[0]!.n) }).toEqual({ table, own: true, other: 0 });
    }
  });

  it('receipts, supplier payments and approval history are append-only', async () => {
    for (const table of ['goods_receipts', 'goods_receipt_lines', 'supplier_payments', 'approval_request_stages', 'approval_actions']) {
      const upd = await pgError(asTenant(tenantA, (db) => sql`update ${sql.table(table)} set tenant_id = tenant_id`.execute(db)));
      const del = await pgError(asTenant(tenantA, (db) => sql`delete from ${sql.table(table)}`.execute(db)));
      expect({ table, upd: upd.code, del: del.code }).toEqual({ table, upd: '42501', del: '42501' });
    }
  });

  it('documents with a lifecycle can change status but never be deleted', async () => {
    for (const table of ['transfers', 'reservations', 'stock_counts', 'purchase_orders', 'approval_requests', 'suppliers']) {
      const del = await pgError(asTenant(tenantA, (db) => sql`delete from ${sql.table(table)}`.execute(db)));
      expect({ table, del: del.code }).toEqual({ table, del: '42501' });
    }
  });

  it("cannot transfer to another tenant's location (composite FKs)", async () => {
    const own = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantB).executeTakeFirstOrThrow();
    const foreign = await platform.selectFrom('locations').select('id').where('tenantId', '=', tenantA).executeTakeFirstOrThrow();
    const err = await pgError(
      asTenant(tenantB, (db) =>
        db
          .insertInto('transfers')
          .values({ tenantId: tenantB, number: 'TR-X', sourceLocationId: own.id, destinationLocationId: foreign.id })
          .execute(),
      ),
    );
    expect(err.code).toBe('23503');
  });

  it('the ledger reconciles: stock levels equal the sum of movements per bucket', async () => {
    const { rows } = await sql<{ n: string }>`
      select count(*) as n from stock_levels sl
      full join (select tenant_id, location_id, variant_id,
                        coalesce(sum(qty) filter (where bucket = 'on_hand'), 0) as oh,
                        coalesce(sum(qty) filter (where bucket = 'reserved'), 0) as rs
                 from stock_movements group by 1, 2, 3) m using (tenant_id, location_id, variant_id)
      where coalesce(sl.on_hand, 0) <> coalesce(m.oh, 0) or coalesce(sl.reserved, 0) <> coalesce(m.rs, 0)`.execute(platform);
    expect(Number(rows[0]!.n)).toBe(0);
  });
});

describe('Row-Level Security - cash & reporting (M4)', () => {
  const M4_TABLES = ['cashbox_periods', 'cashbox_movements', 'remittances', 'expense_categories', 'expense_limits', 'expenses', 'export_jobs'];
  const SEEDED = M4_TABLES.filter((t) => t !== 'export_jobs'); // exports only exist once someone asks for one

  it('covers every M4 table, each with RLS forced', async () => {
    expect(tenantTables).toEqual(expect.arrayContaining(M4_TABLES));
    const { rows } = await sql<{ relname: string }>`
      select relname from pg_class where relname in (${sql.join(M4_TABLES)}) and relrowsecurity and relforcerowsecurity`.execute(platform);
    expect(rows.map((r) => r.relname).sort()).toEqual([...M4_TABLES].sort());
  });

  it('every seeded M4 table has rows for one tenant and none visible to the other', async () => {
    for (const table of SEEDED) {
      const own = await asTenant(tenantA, (db) => sql<{ n: string }>`select count(*) as n from ${sql.table(table)}`.execute(db));
      const other = await asTenant(tenantB, (db) =>
        sql<{ n: string }>`select count(*) as n from ${sql.table(table)} where tenant_id = ${tenantA}`.execute(db),
      );
      expect({ table, own: Number(own.rows[0]!.n) > 0, other: Number(other.rows[0]!.n) }).toEqual({ table, own: true, other: 0 });
    }
  });

  it("cannot write into another tenant's cashbox (WITH CHECK + composite FKs)", async () => {
    const foreign = await platform
      .selectFrom('cashboxPeriods')
      .select(['id', 'locationId'])
      .where('tenantId', '=', tenantA)
      .executeTakeFirstOrThrow();
    const asOther = await pgError(
      asTenant(tenantB, (db) =>
        db
          .insertInto('cashboxMovements')
          .values({ tenantId: tenantA, periodId: foreign.id, locationId: foreign.locationId, currency: 'EGP', kind: 'shift_close', amount: '1000' })
          .execute(),
      ),
    );
    expect(['42501', '23514']).toContain(asOther.code); // the period is invisible to tenant B, so the guard or RLS refuses
    const ownTenant = await pgError(
      asTenant(tenantB, (db) =>
        db
          .insertInto('cashboxMovements')
          .values({ tenantId: tenantB, periodId: foreign.id, locationId: foreign.locationId, currency: 'EGP', kind: 'shift_close', amount: '1000' })
          .execute(),
      ),
    );
    expect(['23503', '23514']).toContain(ownTenant.code);
  });

  it('the cash ledger is append-only and no cash document can be deleted', async () => {
    const upd = await pgError(asTenant(tenantA, (db) => sql`update cashbox_movements set amount = amount + 1`.execute(db)));
    const del = await pgError(asTenant(tenantA, (db) => sql`delete from cashbox_movements`.execute(db)));
    expect([upd.code, del.code]).toEqual(['42501', '42501']);
    for (const table of ['cashbox_periods', 'remittances', 'expenses', 'expense_categories']) {
      const d = await pgError(asTenant(tenantA, (db) => sql`delete from ${sql.table(table)}`.execute(db)));
      expect({ table, del: d.code }).toEqual({ table, del: '42501' });
    }
  });

  it('closed periods and settled expenses are frozen; no movement can land in a closed period', async () => {
    const closed = await platform
      .selectFrom('cashboxPeriods')
      .select(['id', 'locationId', 'currency'])
      .where('tenantId', '=', tenantA)
      .where('status', '=', 'closed')
      .executeTakeFirstOrThrow();
    const reopen = await pgError(
      asTenant(tenantA, (db) => db.updateTable('cashboxPeriods').set({ note: 'edited' }).where('id', '=', closed.id).execute()),
    );
    expect(reopen.code).toBe('23514');
    const late = await pgError(
      asTenant(tenantA, (db) =>
        db
          .insertInto('cashboxMovements')
          .values({
            tenantId: tenantA,
            periodId: closed.id,
            locationId: closed.locationId,
            currency: closed.currency,
            kind: 'shift_close',
            amount: '5',
          })
          .execute(),
      ),
    );
    expect(late.code).toBe('23514');
    for (const status of ['paid', 'rejected', 'cancelled'] as const) {
      const e = await platform
        .selectFrom('expenses')
        .select('id')
        .where('tenantId', '=', tenantA)
        .where('status', '=', status)
        .executeTakeFirstOrThrow();
      const err = await pgError(asTenant(tenantA, (db) => db.updateTable('expenses').set({ amount: '1' }).where('id', '=', e.id).execute()));
      expect({ status, code: err.code }).toEqual({ status, code: '23514' });
    }
  });

  it('a branch has at most one open period, and a shift flows into the box at most once', async () => {
    const open = await platform
      .selectFrom('cashboxPeriods')
      .select(['locationId', 'currency'])
      .where('tenantId', '=', tenantA)
      .where('status', '=', 'open')
      .executeTakeFirstOrThrow();
    const second = await pgError(
      asTenant(tenantA, (db) =>
        db
          .insertInto('cashboxPeriods')
          .values({ tenantId: tenantA, number: 'CB-DUP', locationId: open.locationId, currency: open.currency })
          .execute(),
      ),
    );
    expect(second.code).toBe('23505');
    const inflow = await platform
      .selectFrom('cashboxMovements as m')
      .innerJoin('cashboxPeriods as p', (j) => j.onRef('p.id', '=', 'm.periodId').onRef('p.tenantId', '=', 'm.tenantId'))
      .select(['m.refId', 'm.locationId', 'm.currency'])
      .where('m.tenantId', '=', tenantA)
      .where('m.kind', '=', 'shift_close')
      .executeTakeFirstOrThrow();
    const openHere = await platform
      .selectFrom('cashboxPeriods')
      .select('id')
      .where('locationId', '=', inflow.locationId)
      .where('status', '=', 'open')
      .executeTakeFirstOrThrow();
    const again = await pgError(
      asTenant(tenantA, (db) =>
        db
          .insertInto('cashboxMovements')
          .values({
            tenantId: tenantA,
            periodId: openHere.id,
            locationId: inflow.locationId,
            currency: inflow.currency,
            kind: 'shift_close',
            amount: '10',
            refType: 'shift',
            refId: inflow.refId,
          })
          .execute(),
      ),
    );
    expect(again.code).toBe('23505');
  });

  it('the cash ledger reconciles: every closed period carries exactly what stayed into the next one', async () => {
    // sum(movements) of a closed period = counted - remitted = carried over; expected = counted - variance.
    const { rows: bad } = await sql<{ number: string }>`
      select p.number from cashbox_periods p
      join (select tenant_id, period_id, sum(amount) as total from cashbox_movements group by 1, 2) m on m.tenant_id = p.tenant_id and m.period_id = p.id
      where p.status = 'closed' and (m.total <> p.carried_over or p.expected_cash + p.variance <> p.counted_cash or p.counted_cash - p.remitted <> p.carried_over)`.execute(
      platform,
    );
    expect(bad).toEqual([]);
    // Each period opens with an 'opening' movement equal to its opening balance, which is the previous period's carry-over.
    const { rows: chain } = await sql<{ number: string }>`
      select p.number from cashbox_periods p
      left join cashbox_movements o on o.tenant_id = p.tenant_id and o.period_id = p.id and o.kind = 'opening'
      left join lateral (select carried_over from cashbox_periods q where q.tenant_id = p.tenant_id and q.location_id = p.location_id
                         and q.status = 'closed' and q.closed_at <= p.opened_at order by q.closed_at desc limit 1) prev on true
      where o.amount is distinct from p.opening_balance or p.opening_balance <> coalesce(prev.carried_over, 0)`.execute(platform);
    expect(chain).toEqual([]);
  });
});
