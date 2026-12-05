/**
 * HTTP-level behaviour of Milestone 1: auth, tenant isolation through the API,
 * dynamic RBAC with location scope, plan limits/features, catalogue and audit.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { isValidEan13 } from '../src/catalog/barcode';
import { as, bootApp, login, PLATFORM_TOKEN, resetAndSeed } from './helpers';

const NILE = 'nile-threads';
const BAYT = 'bayt-alazyaa';

let app: INestApplication;
let owner: ReturnType<typeof as>;
let baytOwner: ReturnType<typeof as>;

beforeAll(async () => {
  await resetAndSeed();
  app = await bootApp();
  owner = as(app, (await login(app, NILE, 'owner@nile-threads.example')).accessToken);
  baytOwner = as(app, (await login(app, BAYT, 'owner@bayt-alazyaa.example')).accessToken);
});

afterAll(async () => {
  await app?.close();
});

const platform = () => ({
  patch: (url: string, body: object) =>
    request(app.getHttpServer()).patch(`/api/v1/platform${url}`).set('authorization', `Bearer ${PLATFORM_TOKEN}`).send(body),
  get: (url: string) => request(app.getHttpServer()).get(`/api/v1/platform${url}`).set('authorization', `Bearer ${PLATFORM_TOKEN}`),
});

describe('authentication', () => {
  it('rejects a wrong password and an unknown company with the same error', async () => {
    const server = app.getHttpServer();
    const wrongPw = await request(server)
      .post('/api/v1/auth/login')
      .send({ tenant: NILE, email: 'owner@nile-threads.example', password: 'nope-nope' });
    const wrongTenant = await request(server)
      .post('/api/v1/auth/login')
      .send({ tenant: 'no-such-co', email: 'owner@nile-threads.example', password: 'nope-nope' });
    expect(wrongPw.status).toBe(401);
    expect(wrongTenant.status).toBe(401);
    expect(wrongPw.body.code).toBe('INVALID_CREDENTIALS');
    expect(wrongTenant.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('a user exists only inside their own company', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ tenant: BAYT, email: 'owner@nile-threads.example', password: 'Demo@12345' });
    expect(res.status).toBe(401);
  });

  it('requires a token on tenant routes', async () => {
    await request(app.getHttpServer()).get('/api/v1/products').expect(401);
  });

  it('rotates refresh tokens and revokes the family when an old one is replayed', async () => {
    const server = app.getHttpServer();
    const first = await login(app, NILE, 'sara.ibrahim@nile-threads.example');
    const rotated = await request(server).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200);

    // Replay of the already-used token: treated as theft.
    await request(server).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(401);
    // ...which also kills the token issued by the rotation.
    await request(server).post('/api/v1/auth/refresh').send({ refreshToken: rotated.body.refreshToken }).expect(401);
  });

  it('returns the session grants that drive the UI', async () => {
    const me = await owner.get('/auth/me').expect(200);
    expect(me.body.tenant.slug).toBe(NILE);
    expect(me.body.tenant.features).toEqual(expect.arrayContaining(['seasons', 'collections']));
    expect(me.body.grants).toEqual(expect.arrayContaining([{ permission: 'roles.manage', locations: 'all' }]));
  });
});

describe('tenant isolation through the API', () => {
  it("one company cannot read or edit another company's records by id", async () => {
    const product = (await owner.get('/products?search=POLO-01').expect(200)).body.items[0];
    const branch = (await owner.get('/locations?type=branch').expect(200)).body.items[0];

    await baytOwner.get(`/products/${product.id}`).expect(404);
    await baytOwner.patch(`/products/${product.id}`, { nameEn: 'hijacked' }).expect(404);
    await baytOwner.patch(`/locations/${branch.id}`, { nameEn: 'hijacked' }).expect(404);

    const still = await owner.get(`/products/${product.id}`).expect(200);
    expect(still.body.nameEn).toBe('Classic Piqué Polo');
  });

  it('lists contain only own data even for identical codes', async () => {
    const baytProducts = (await baytOwner.get('/products').expect(200)).body;
    expect(baytProducts.total).toBe(2);
    expect(baytProducts.items.map((p: { nameEn: string }) => p.nameEn).sort()).toEqual(['Everyday Abaya', 'Ladies Polo']);
  });
});

describe('dynamic RBAC', () => {
  it('scopes a location permission to the assigned branches only (FR-RBAC-04)', async () => {
    const supervisor = as(app, (await login(app, NILE, 'karim.fathy@nile-threads.example')).accessToken);
    const visible = (await supervisor.get('/locations').expect(200)).body.items.map((l: { code: string }) => l.code);
    expect(visible.sort()).toEqual(['CAI-CS', 'CAI-HEL', 'CAI-MAA']);

    const all = (await owner.get('/locations').expect(200)).body.items as { id: string; code: string }[];
    const riyadh = all.find((l) => l.code === 'RUH-NKH')!;
    const res = await supervisor.get(`/locations/${riyadh.id}`).expect(403);
    expect(res.body.code).toBe('OUT_OF_SCOPE');
  });

  it('denies an action the role does not grant', async () => {
    const cashier = as(app, (await login(app, NILE, 'omar.hassan@nile-threads.example')).accessToken);
    const res = await cashier.get('/roles').expect(403);
    expect(res.body).toMatchObject({ code: 'PERMISSION_DENIED', details: { permission: 'roles.view' } });
  });

  it('applies permission changes immediately, without re-login (FR-RBAC-01)', async () => {
    const cashier = as(app, (await login(app, NILE, 'omar.hassan@nile-threads.example')).accessToken);
    await cashier.get('/roles').expect(403);

    const role = ((await owner.get('/roles').expect(200)).body as { id: string; name: string; permissions: string[] }[]).find(
      (r) => r.name === 'Cashier',
    )!;
    await owner.patch(`/roles/${role.id}`, { permissions: [...role.permissions, 'roles.view'] }).expect(200);
    await cashier.get('/roles').expect(200);

    await owner.patch(`/roles/${role.id}`, { permissions: role.permissions }).expect(200);
    await cashier.get('/roles').expect(403);
  });

  it('creates, copies and deletes custom roles; refuses to delete one in use', async () => {
    const created = await owner.post('/roles', { name: 'Area Supervisor - Gulf', permissions: ['locations.view', 'transfers.approve'] }).expect(201);
    const copy = await owner.post(`/roles/${created.body.id}/copy`, { name: 'Area Supervisor - Delta' }).expect(201);
    expect(copy.body.permissions).toEqual(['locations.view', 'transfers.approve']);

    const inUse = ((await owner.get('/roles').expect(200)).body as { id: string; name: string }[]).find((r) => r.name === 'Branch Manager')!;
    await owner.delete(`/roles/${inUse.id}`).expect(409);
    await owner.delete(`/roles/${copy.body.id}`).expect(204);
  });

  it('protects the Owner system role and blocks self-promotion to it', async () => {
    const roles = (await owner.get('/roles').expect(200)).body as { id: string; isSystem: boolean }[];
    const ownerRole = roles.find((r) => r.isSystem)!;
    await owner.patch(`/roles/${ownerRole.id}`, { permissions: [] }).expect(403);
    await owner.delete(`/roles/${ownerRole.id}`).expect(403);

    const admin = as(app, (await login(app, NILE, 'mona.adel@nile-threads.example')).accessToken);
    const me = await admin.get('/auth/me').expect(200);
    const res = await admin.put(`/users/${me.body.user.id}/assignments`, { assignments: [{ roleId: ownerRole.id, allLocations: true }] }).expect(403);
    expect(res.body.code).toBe('SYSTEM_ROLE_PROTECTED');
  });

  it('refuses to scope an assignment to another company branch', async () => {
    const baytBranch = (await baytOwner.get('/locations').expect(200)).body.items[0];
    const role = ((await owner.get('/roles').expect(200)).body as { id: string; name: string }[]).find((r) => r.name === 'Cashier')!;
    const res = await owner.post('/users', {
      email: 'intruder@nile-threads.example',
      fullName: 'Cross Tenant',
      password: 'Long-enough-pw-1',
      assignments: [{ roleId: role.id, allLocations: false, locationIds: [baytBranch.id] }],
    });
    expect(res.status).toBe(409);
  });

  it('writes permission changes to the audit log with before/after (FR-RBAC-05)', async () => {
    const log = await owner.get('/audit-logs?entityType=role&pageSize=50').expect(200);
    const update = (log.body.items as { action: string; before: { permissions: string[] }; after: { permissions: string[] } }[]).find(
      (e) => e.action === 'role.update' && e.after.permissions.includes('roles.view'),
    );
    expect(update).toBeDefined();
    expect(update!.before.permissions).not.toContain('roles.view');
  });
});

describe('subscription plans', () => {
  it('enforces plan limits and lifts them when the operator edits the plan (FR-SUB-02)', async () => {
    const branch = { type: 'branch', code: 'JED-01', nameEn: 'Jeddah - Tahlia St.', nameAr: 'جدة - شارع التحلية', currency: 'SAR' };
    const blocked = await baytOwner.post('/locations', branch).expect(402);
    expect(blocked.body).toMatchObject({ code: 'PLAN_LIMIT_REACHED', details: { resource: 'branches', limit: 1, used: 1 } });

    const starter = ((await platform().get('/plans').expect(200)).body as { id: string; code: string }[]).find((p) => p.code === 'starter')!;
    await platform().patch(`/plans/${starter.id}`, { maxBranches: 2 }).expect(200);
    await baytOwner.post('/locations', branch).expect(201);
    await platform().patch(`/plans/${starter.id}`, { maxBranches: 1 }).expect(200);
  });

  it('gates seasons and collections to plans with those features', async () => {
    const res = await baytOwner.post('/catalog/seasons', { code: 'SS27', nameEn: 'Summer 2027', nameAr: 'صيف 2027' }).expect(402);
    expect(res.body.code).toBe('PLAN_FEATURE_UNAVAILABLE');
    await owner.post('/catalog/seasons', { code: 'SS27', nameEn: 'Summer 2027', nameAr: 'صيف 2027' }).expect(201);
  });

  it('rejects the operator API without the platform token', async () => {
    await request(app.getHttpServer()).get('/api/v1/platform/plans').expect(401);
  });
});

describe('catalogue', () => {
  it('builds the size x colour matrix with unique EAN-13 barcodes and per-currency prices', async () => {
    const sizes = (await owner.get('/catalog/sizes').expect(200)).body as { id: string; code: string }[];
    const colours = (await owner.get('/catalog/colours').expect(200)).body as { id: string; code: string }[];
    const pick = (codes: string[], list: { id: string; code: string }[]) => codes.map((c) => list.find((x) => x.code === c)!.id);

    const product = await owner
      .post('/products', { code: 'KNIT-11', nameEn: 'Merino Knit Sweater', nameAr: 'بلوفر صوف ميرينو', maxDiscountPct: 15 })
      .expect(201);
    const withVariants = await owner
      .post(`/products/${product.body.id}/variants`, { sizeIds: pick(['M', 'L', 'XXL'], sizes), colourIds: pick(['NVY', 'GRY'], colours) })
      .expect(201);

    const variants = withVariants.body.variants as { id: string; sku: string; barcode: string; size: { code: string } }[];
    expect(variants).toHaveLength(6);
    expect(new Set(variants.map((v) => v.barcode)).size).toBe(6);
    expect(variants.every((v) => isValidEan13(v.barcode))).toBe(true);
    expect(variants.map((v) => v.sku)).toContain('KNIT-11-NVY-XXL');

    // Extending the matrix keeps existing variants and their barcodes.
    const extended = await owner
      .post(`/products/${product.body.id}/variants`, { sizeIds: pick(['M', 'XL'], sizes), colourIds: pick(['NVY'], colours) })
      .expect(201);
    expect(extended.body.variants).toHaveLength(7);

    const lists = (await owner.get('/price-lists').expect(200)).body as { id: string; currency: string }[];
    const egp = lists.find((l) => l.currency === 'EGP')!;
    const sar = lists.find((l) => l.currency === 'SAR')!;
    const items = (price: (size: string) => string) => variants.map((v) => ({ variantId: v.id, price: price(v.size.code) }));
    await owner.put(`/price-lists/${egp.id}/prices`, { items: items((s) => (s === 'XXL' ? '1899' : '1799')) }).expect(200);
    await owner.put(`/price-lists/${sar.id}/prices`, { items: items((s) => (s === 'XXL' ? '299' : '279')) }).expect(200);

    const final = (await owner.get(`/products/${product.body.id}`).expect(200)).body;
    const xxl = final.variants.find((v: { sku: string }) => v.sku === 'KNIT-11-NVY-XXL');
    const m = final.variants.find((v: { sku: string }) => v.sku === 'KNIT-11-NVY-M');
    expect(xxl.prices).toEqual({ EGP: '1899', SAR: '299' });
    expect(m.prices).toEqual({ EGP: '1799', SAR: '279' });
  });

  it('allows one price list per currency only', async () => {
    await owner.post('/price-lists', { currency: 'EGP', name: 'Second EGP list' }).expect(409);
  });

  it('validates input with the shared schemas', async () => {
    const res = await owner.post('/products', { code: 'bad code!', nameEn: '', nameAr: 'x' }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('tenant settings', () => {
  it('stores offline alert and lock thresholds as independent settings (FR-OFF-06/07)', async () => {
    const res = await owner.patch('/settings', { offline: { alertAfterHours: 12, lockAfterHours: 48 } }).expect(200);
    expect(res.body.offline).toEqual({ alertAfterHours: 12, lockAfterHours: 48 });
    expect(res.body.returns.windowDays).toBe(14);
    await owner.patch('/settings', { offline: { lockAfterHours: 6 } }).expect(400);
  });
});
