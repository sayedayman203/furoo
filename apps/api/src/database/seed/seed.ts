import { sql, type Kysely } from 'kysely';
import { internalEan13 } from '../../catalog/barcode';
import { hashPassword } from '../../auth/password';
import { provisionTenant } from '../../platform/provisioning.service';
import type { Database } from '../schema';
import { seedCash } from './cash-demo';
import { seedInventory } from './inventory-demo';
import { seedOpeningStock, seedPosHistory } from './pos-demo';
import { DEMO_PASSWORD, DEMO_TENANTS, PLANS, type DemoTenant } from './demo-data';

/**
 * Loads plans and the demo tenants through the platform (BYPASSRLS) connection.
 * Tenant ids are written explicitly; composite FKs still keep every reference
 * inside its own tenant.
 */
export async function seedDemo(db: Kysely<Database>, opts: { reset?: boolean; log?: (m: string) => void } = {}): Promise<void> {
  const log = opts.log ?? (() => {});
  if (opts.reset) {
    // Rows guarded by "in use" foreign keys go first; everything else cascades from tenants.
    // POS history is append-only for the app, but the platform role may clear it.
    for (const t of [
      'exportJobs',
      'expenses',
      'remittances',
      'cashboxMovements',
      'cashboxPeriods',
      'expenseLimits',
      'expenseCategories',
      'approvalActions',
      'approvalRequestStages',
      'approvalRequests',
      'workflowStages',
      'stockCountLines',
      'stockCounts',
      'transferLines',
      'transfers',
      'reservations',
      'supplierPayments',
      'goodsReceiptLines',
      'goodsReceipts',
      'purchaseOrderLines',
      'purchaseOrders',
      'suppliers',
      'salePayments',
      'saleLines',
      'sales',
      'syncEvents',
      'posAlerts',
      'shifts',
      'stockMovements',
      'stockLevels',
      'posDevices',
      'customers',
    ] as const) {
      await db.deleteFrom(t).execute();
    }
    await db.deleteFrom('roleAssignments').execute();
    await db.deleteFrom('productVariants').execute();
    await db.deleteFrom('tenants').execute();
    await db.deleteFrom('plans').execute();
    log('reset: all tenants and plans removed');
  }

  for (const plan of PLANS) {
    await db
      .insertInto('plans')
      .values(plan)
      .onConflict((oc) => oc.column('code').doUpdateSet(plan))
      .execute();
  }
  log(`plans: ${PLANS.map((p) => p.code).join(', ')}`);

  // One hash for every demo user keeps seeding fast; never do this outside demo data.
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  for (const tenant of DEMO_TENANTS) {
    const exists = await db.selectFrom('tenants').select('id').where('slug', '=', tenant.slug).executeTakeFirst();
    if (exists) {
      log(`tenant ${tenant.slug} already exists, skipped (use --reset to reload)`);
      continue;
    }
    const tenantId = await seedTenant(db, tenant, passwordHash);
    await seedOpeningStock(db, tenantId);
    if (tenant.posHistory) await seedPosHistory(db, tenantId);
    if (tenant.posHistory) await seedInventory(db, tenantId);
    if (tenant.posHistory) await seedCash(db, tenantId);
    log(`tenant ${tenant.slug}: ${tenant.locations.length} locations, ${tenant.users.length + 1} users, ${tenant.products.length} products`);
  }
  // Fresh planner statistics: right after a bulk reset the tables look empty to
  // the planner, which then picks nested loops that take seconds on the
  // dashboard queries. (Skipped silently where the role may not analyze.)
  await sql`analyze`.execute(db);
}

async function seedTenant(db: Kysely<Database>, t: DemoTenant, passwordHash: string): Promise<string> {
  const { tenantId } = await provisionTenant(db, {
    slug: t.slug,
    name: t.name,
    planCode: t.plan,
    currencies: t.currencies,
    owner: { ...t.owner, password: DEMO_PASSWORD },
  });

  await db.transaction().execute(async (trx) => {
    const locations = await trx
      .insertInto('locations')
      .values(
        t.locations.map((l) => ({
          tenantId,
          type: l.type,
          code: l.code,
          nameEn: l.nameEn,
          nameAr: l.nameAr,
          city: l.city,
          currency: l.currency ?? null,
          timezone: l.timezone ?? 'Africa/Cairo',
        })),
      )
      .returning(['id', 'code'])
      .execute();
    const locationId = new Map(locations.map((l) => [l.code, l.id]));

    const roleId = new Map<string, string>();
    for (const role of t.roles) {
      const { id } = await trx
        .insertInto('roles')
        .values({ tenantId, name: role.name, description: role.description })
        .returning('id')
        .executeTakeFirstOrThrow();
      roleId.set(role.name, id);
      await trx
        .insertInto('rolePermissions')
        .values(role.permissions.map((permissionCode) => ({ tenantId, roleId: id, permissionCode })))
        .execute();
    }

    for (const u of t.users) {
      const { id: userId } = await trx
        .insertInto('users')
        .values({ tenantId, email: u.email, fullName: u.fullName, locale: u.locale, passwordHash })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (!u.role) continue;
      const { id: assignmentId } = await trx
        .insertInto('roleAssignments')
        .values({ tenantId, userId, roleId: roleId.get(u.role)!, allLocations: u.scope === 'all' })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (Array.isArray(u.scope)) {
        await trx
          .insertInto('roleAssignmentLocations')
          .values(u.scope.map((code) => ({ tenantId, assignmentId, locationId: locationId.get(code)! })))
          .execute();
      }
    }

    const sizes = await trx
      .insertInto('sizes')
      .values(t.sizes.map((s) => ({ tenantId, ...s })))
      .returning(['id', 'code'])
      .execute();
    const colours = await trx
      .insertInto('colours')
      .values(t.colours.map((c) => ({ tenantId, ...c })))
      .returning(['id', 'code'])
      .execute();
    const sizeId = new Map(sizes.map((s) => [s.code, s.id]));
    const colourId = new Map(colours.map((c) => [c.code, c.id]));

    const categoryId = new Map<string, string>();
    for (const c of t.categories) {
      const { id } = await trx
        .insertInto('categories')
        .values({ tenantId, nameEn: c.nameEn, nameAr: c.nameAr })
        .returning('id')
        .executeTakeFirstOrThrow();
      categoryId.set(c.key, id);
    }

    const seasonId = new Map<string, string>();
    for (const s of t.seasons ?? []) {
      const { id } = await trx
        .insertInto('seasons')
        .values({ tenantId, ...s })
        .returning('id')
        .executeTakeFirstOrThrow();
      seasonId.set(s.code, id);
    }
    const collectionId = new Map<string, string>();
    for (const c of t.collections ?? []) {
      const { id } = await trx
        .insertInto('collections')
        .values({ tenantId, code: c.code, nameEn: c.nameEn, nameAr: c.nameAr, seasonId: c.season ? seasonId.get(c.season)! : null })
        .returning('id')
        .executeTakeFirstOrThrow();
      collectionId.set(c.code, id);
    }

    const priceLists = await trx.selectFrom('priceLists').select(['id', 'currency']).where('tenantId', '=', tenantId).execute();
    let barcodeSeq = 0;

    for (const p of t.products) {
      const { id: productId } = await trx
        .insertInto('products')
        .values({
          tenantId,
          code: p.code,
          nameEn: p.nameEn,
          nameAr: p.nameAr,
          categoryId: categoryId.get(p.category) ?? null,
          seasonId: p.season ? seasonId.get(p.season)! : null,
          collectionId: p.collection ? collectionId.get(p.collection)! : null,
          maxDiscountPct: p.maxDiscountPct,
          isReturnable: p.isReturnable ?? true,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const combos = p.colours.flatMap((c) => p.sizes.map((s) => ({ c, s })));
      const variants = await trx
        .insertInto('productVariants')
        .values(
          combos.map(({ c, s }) => ({
            tenantId,
            productId,
            sizeId: sizeId.get(s)!,
            colourId: colourId.get(c)!,
            sku: `${p.code}-${c}-${s}`,
            barcode: internalEan13(++barcodeSeq),
          })),
        )
        .returning(['id'])
        .execute();

      const prices = priceLists.flatMap((pl) => {
        const base = p.prices[pl.currency as keyof typeof p.prices];
        if (base === undefined) return [];
        return combos.map(({ s }, i) => {
          const extra = p.upcharge?.sizes.includes(s) ? (p.upcharge.amount[pl.currency as keyof typeof p.upcharge.amount] ?? 0) : 0;
          return { tenantId, priceListId: pl.id, variantId: variants[i]!.id, price: base + extra };
        });
      });
      if (prices.length) await trx.insertInto('variantPrices').values(prices).execute();
    }

    await trx.insertInto('tenantCounters').values({ tenantId, name: 'barcode', value: barcodeSeq }).execute();
  });
  return tenantId;
}
