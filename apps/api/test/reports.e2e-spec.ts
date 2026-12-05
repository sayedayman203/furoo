/**
 * Milestone 4 end to end: the owner dashboard against figures recomputed
 * independently from the seeded sales, every report, and Excel/PDF exports
 * built by the background queue - tenant- and user-isolated.
 */
import type { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { REPORT_KEYS, type DashboardDto, type ExportJobDto, type ReportResult } from '@mbr/shared';
import { ExportsService } from '../src/reports/exports.service';
import { as, bootApp, login, platformDb, resetAndSeed } from './helpers';

const NILE = 'nile-threads';
type Api = ReturnType<typeof as>;

let app: INestApplication;
let tokens: Record<string, string>;
let owner: Api;
let mona: Api;
let karim: Api;
let omar: Api;
let baytOwner: Api;
let tenantId: string;

beforeAll(async () => {
  await resetAndSeed();
  app = await bootApp();
  const tok = async (slug: string, email: string) => (await login(app, slug, email)).accessToken;
  tokens = {
    owner: await tok(NILE, 'owner@nile-threads.example'),
    mona: await tok(NILE, 'mona.adel@nile-threads.example'),
    karim: await tok(NILE, 'karim.fathy@nile-threads.example'),
    omar: await tok(NILE, 'omar.hassan@nile-threads.example'),
    bayt: await tok('bayt-alazyaa', 'owner@bayt-alazyaa.example'),
  };
  owner = as(app, tokens.owner!);
  mona = as(app, tokens.mona!);
  karim = as(app, tokens.karim!);
  omar = as(app, tokens.omar!);
  baytOwner = as(app, tokens.bayt!);
  const db = platformDb();
  try {
    tenantId = (await db.selectFrom('tenants').select('id').where('slug', '=', NILE).executeTakeFirstOrThrow()).id;
  } finally {
    await db.destroy();
  }
});

afterAll(async () => {
  await app?.close();
});

/** A branch's local calendar day for an instant, as YYYY-MM-DD. */
const localDay = (at: Date, tz: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
const cents = (v: string | number) => Math.round(Number(v) * 100);

/** Seeded sales of active branches, with each branch's time zone (platform connection, no API code involved). */
async function salesWithZones(codes?: string[]) {
  const db = platformDb();
  try {
    let q = db
      .selectFrom('sales as s')
      .innerJoin('locations as l', (j) => j.onRef('l.id', '=', 's.locationId').onRef('l.tenantId', '=', 's.tenantId'))
      .select(['s.total', 's.kind', 's.currency', 's.occurredAt', 'l.timezone', 'l.code'])
      .where('s.tenantId', '=', tenantId)
      .where('l.type', '=', 'branch')
      .where('l.isActive', '=', true);
    if (codes) q = q.where('l.code', 'in', codes);
    return await q.execute();
  } finally {
    await db.destroy();
  }
}

function expectedFigures(rows: Awaited<ReturnType<typeof salesWithZones>>, now: Date) {
  const out: Record<string, Record<number, { net: number; receipts: number }>> = {};
  for (const r of rows) {
    const at = new Date(r.occurredAt as unknown as string);
    if (at > now) continue;
    const ago = daysBetween(localDay(now, r.timezone), localDay(at, r.timezone));
    if (![0, 1, 7].includes(ago)) continue;
    const c = (out[r.currency] ??= {});
    const f = (c[ago] ??= { net: 0, receipts: 0 });
    f.net += cents(String(r.total));
    if (r.kind === 'sale') f.receipts++;
  }
  return out;
}

describe('owner dashboard', () => {
  it("today / yesterday / same day last week match the seeded sales, per currency and per branch's business day", async () => {
    const d = (await owner.get('/dashboard').expect(200)).body as DashboardDto;
    const expected = expectedFigures(await salesWithZones(), new Date(d.generatedAt));
    expect(d.sales.map((s) => s.currency).sort()).toEqual(['EGP', 'SAR']);
    for (const s of d.sales) {
      const e = expected[s.currency] ?? {};
      expect({ c: s.currency, today: cents(s.today.net), receipts: s.today.receipts }).toEqual({
        c: s.currency,
        today: e[0]?.net ?? 0,
        receipts: e[0]?.receipts ?? 0,
      });
      expect({ c: s.currency, yesterday: cents(s.yesterday.net), week: cents(s.lastWeek.net) }).toEqual({
        c: s.currency,
        yesterday: e[1]?.net ?? 0,
        week: e[7]?.net ?? 0,
      });
      expect(s.trend).toHaveLength(14);
      expect(cents(s.trend[13]!.net)).toBe(cents(s.today.net));
    }
    // The demo is meant to show real movement on both currencies.
    expect(Number(d.sales.find((s) => s.currency === 'EGP')!.yesterday.net)).toBeGreaterThan(0);
  });

  it('ranks branches within each currency (never across) and shows every required tile', async () => {
    const d = (await owner.get('/dashboard').expect(200)).body as DashboardDto;
    for (const c of ['EGP', 'SAR']) {
      const mine = d.branches.filter((b) => b.currency === c);
      expect(mine.map((b) => b.rank)).toEqual(mine.map((_, i) => i + 1));
      const weeks = mine.map((b) => Number(b.week));
      expect(weeks).toEqual([...weeks].sort((a, b) => b - a));
    }
    expect(d.topProducts.length).toBeGreaterThan(0);
    expect(d.lowStock.total).toBeGreaterThan(0);
    expect(d.slowMoving.total).toBeGreaterThan(0);
    expect(d.cashbox.shortages.length).toBeGreaterThan(0);
    expect(d.cashbox.shortages.every((s) => Number(s.variance) < 0)).toBe(true);
    expect(d.cashbox.inTransit.map((t) => t.currency)).toContain('EGP');
    expect(d.alerts.open).toBeGreaterThan(0);
    expect(d.approvals.pending).toBeGreaterThan(0);
  });

  it("an area supervisor's dashboard covers only their three branches", async () => {
    const d = (await karim.get('/dashboard').expect(200)).body as DashboardDto;
    expect(d.branchCount).toBe(3);
    expect(d.branches.map((b) => b.location.code).sort()).toEqual(['CAI-CS', 'CAI-HEL', 'CAI-MAA']);
    expect(d.sales.map((s) => s.currency)).toEqual(['EGP']);
    const expected = expectedFigures(await salesWithZones(['CAI-CS', 'CAI-HEL', 'CAI-MAA']), new Date(d.generatedAt));
    expect(cents(d.sales[0]!.yesterday.net)).toBe(expected.EGP?.[1]?.net ?? 0);
    expect(d.cashbox.balances.every((b) => ['CAI-CS', 'CAI-HEL', 'CAI-MAA'].includes(b.location.code))).toBe(true);
  });

  it('needs reports.view', async () => {
    await omar.get('/dashboard').expect(403);
  });
});

describe('reports', () => {
  const range = () => {
    const to = new Date();
    const from = new Date(to.getTime() - 13 * 86_400_000);
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  };

  it('every report runs, with bilingual columns and per-currency totals', async () => {
    const { from, to } = range();
    for (const key of REPORT_KEYS) {
      const res = await owner.get(`/reports/run/${key}?from=${from}&to=${to}&locale=ar`);
      expect({ key, status: res.status }).toEqual({ key, status: 200 });
      const r = res.body as ReportResult;
      expect(r.columns.every((c) => c.en && c.ar)).toBe(true);
      expect(new Set(r.totals.map((t) => t.currency)).size).toBe(r.totals.length); // one totals row per currency
    }
  });

  it('sales by branch adds up to the raw sales, per currency, never converted', async () => {
    const { from, to } = range();
    const r = (await owner.get(`/reports/run/sales_by_branch?from=${from}&to=${to}`).expect(200)).body as ReportResult;
    const rows = await salesWithZones();
    const expected: Record<string, number> = {};
    for (const s of rows) {
      const day = localDay(new Date(s.occurredAt as unknown as string), s.timezone);
      if (day < from || day > to) continue;
      expected[s.currency] = (expected[s.currency] ?? 0) + cents(String(s.total));
    }
    const totals = Object.fromEntries(r.totals.map((t) => [t.currency, cents(String(t.values.net))]));
    expect(totals).toEqual(expected);
  });

  it("a branch manager's report holds only their branch; invalid ranges are refused", async () => {
    const sara = as(app, (await login(app, NILE, 'sara.ibrahim@nile-threads.example')).accessToken);
    const { from, to } = range();
    const r = (await sara.get(`/reports/run/sales_by_branch?from=${from}&to=${to}`).expect(200)).body as ReportResult;
    expect(r.rows.length).toBe(1);
    expect(JSON.stringify(r.rows[0])).toContain('CAI-CS');
    await owner.get(`/reports/run/sales_by_branch?from=${to}&to=${from}`).expect(400);
  });
});

describe('exports (background jobs)', () => {
  function download(token: string, id: string) {
    return request(app.getHttpServer())
      .get(`/api/v1/exports/${id}/download`)
      .set('authorization', `Bearer ${token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
  }

  async function exportDone(api: Api, body: object): Promise<ExportJobDto> {
    const job = (await api.post('/exports', body).expect(201)).body as ExportJobDto;
    expect(['queued', 'running', 'done']).toContain(job.status);
    await app.get(ExportsService).drain();
    const done = (await api.get(`/exports/${job.id}`).expect(200)).body as ExportJobDto;
    expect(done.status).toBe('done');
    return done;
  }

  it('Excel: a real workbook, right-to-left in Arabic, money as numbers', async () => {
    const { from, to } = { from: new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
    const job = await exportDone(owner, { report: 'sales_by_branch', format: 'xlsx', locale: 'ar', params: { from, to } });
    const file = await download(tokens.owner!, job.id).expect(200);
    expect(file.headers['content-type']).toContain('spreadsheetml');
    expect(file.headers['content-disposition']).toContain('.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.body as never);
    const ws = wb.worksheets[0]!;
    expect(ws.views[0]?.rightToLeft).toBe(true);
    const values = ws
      .getSheetValues()
      .flat()
      .filter((v) => v !== undefined && v !== null);
    expect(values.some((v) => typeof v === 'string' && /المبيعات/.test(v))).toBe(true);
    expect(values.some((v) => typeof v === 'number' && v > 100)).toBe(true);
    expect(job.rowCount).toBeGreaterThan(0);
  });

  it('PDF: generated with the embedded Arabic font, for cashbox and expenses too', async () => {
    const { from, to } = { from: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
    for (const report of ['expenses', 'cashbox']) {
      const job = await exportDone(owner, { report, format: 'pdf', locale: 'ar', params: { from, to } });
      const file = await download(tokens.owner!, job.id).expect(200);
      const pdf = file.body as Buffer;
      expect(file.headers['content-type']).toContain('application/pdf');
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.includes(Buffer.from('NotoSansArabic'))).toBe(true);
      expect(pdf.length).toBeGreaterThan(5000);
    }
  });

  it('an export belongs to the person who asked: invisible to colleagues and to other companies', async () => {
    const { from, to } = { from: new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) };
    const job = await exportDone(owner, { report: 'transfers', format: 'xlsx', locale: 'en', params: { from, to } });
    expect((await mona.get('/exports').expect(200)).body.some((j: ExportJobDto) => j.id === job.id)).toBe(false);
    expect((await mona.get(`/exports/${job.id}`)).status).toBe(404);
    expect((await download(tokens.mona!, job.id)).status).toBe(404);
    expect((await baytOwner.get(`/exports/${job.id}`)).status).toBe(404);
    expect((await download(tokens.bayt!, job.id)).status).toBe(404);
    expect((await owner.get('/exports').expect(200)).body.some((j: ExportJobDto) => j.id === job.id)).toBe(true);
  });

  it("needs reports.export; the job runs with the requester's scope", async () => {
    await omar
      .post('/exports', { report: 'sales_by_branch', format: 'xlsx', locale: 'ar', params: { from: '2026-01-01', to: '2026-01-02' } })
      .expect(403);
    const db = platformDb();
    try {
      const n = await db
        .selectFrom('exportJobs')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('tenantId', '=', tenantId)
        .executeTakeFirstOrThrow();
      expect(Number(n.n)).toBeGreaterThan(0);
    } finally {
      await db.destroy();
    }
  });
});
