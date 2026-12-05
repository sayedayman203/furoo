import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { ERROR_CODES, type CreateExportInput, type ExportJobDto, type ReportKey, type ReportParams } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { PlatformDb } from '../database/platform-db.service';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { FileStorage } from '../storage/file-storage';
import { renderPdf } from './render/pdf';
import { renderXlsx } from './render/xlsx';
import { ReportsService } from './reports.service';

interface ClaimedJob {
  tenantId: string;
  id: string;
  requestedBy: string;
}

/** Where export jobs wait. Both drivers claim the job row atomically, so a job runs once. */
interface JobQueue {
  enqueue(job: { tenantId: string; id: string }): Promise<void>;
  close(): Promise<void>;
}

const CONTENT_TYPES = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' } as const;

/**
 * Report exports (SRS 6.3) as background jobs.
 *
 *  - POST /exports writes an `export_jobs` row (status queued) in the
 *    caller's tenant transaction and returns at once.
 *  - Driver: BullMQ when REDIS_URL is set (job id pushed to Redis); otherwise
 *    an in-process worker that polls the table. Either way the worker CLAIMS
 *    the row with `FOR UPDATE SKIP LOCKED` (several API instances are safe)
 *    using the platform connection only to find it, then builds the report
 *    inside the company's own RLS transaction AS THE REQUESTER, with their
 *    grants re-loaded at run time (`reports.export` scope).
 *  - The file goes to FileStorage under `<tenant>/exports/<job>.<ext>`;
 *    download looks the job up through RLS and only for its requester.
 */
@Injectable()
export class ExportsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('ExportWorker');
  private timer?: NodeJS.Timeout;
  private draining?: Promise<number>;
  private queue?: JobQueue;

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly platformDb: PlatformDb,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly reports: ReportsService,
    @Inject(FileStorage) private readonly storage: FileStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.REDIS_URL && this.config.NODE_ENV !== 'test') {
      this.queue = await this.bullmq(this.config.REDIS_URL);
      this.logger.log('Export jobs: BullMQ');
      return;
    }
    if (this.config.NODE_ENV !== 'test' && this.config.EXPORT_POLL_MS > 0) {
      this.timer = setInterval(() => void this.drain().catch((e: unknown) => this.logger.error(e)), this.config.EXPORT_POLL_MS);
      this.timer.unref();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.queue?.close();
    await this.draining;
  }

  private async bullmq(url: string): Promise<JobQueue> {
    const { Queue, Worker } = await import('bullmq');
    const u = new URL(url);
    const connection = { host: u.hostname, port: Number(u.port || 6379), password: u.password || undefined, maxRetriesPerRequest: null };
    const queue = new Queue('mbr-exports', { connection });
    const worker = new Worker(
      'mbr-exports',
      async (job) => {
        const ran = await this.runOne(String(job.data.id));
        // Not committed yet (the request is still finishing): let BullMQ retry with backoff.
        if (!ran) throw new Error('export job not claimable yet');
      },
      { connection, concurrency: 2 },
    );
    worker.on('failed', (job, err) => this.logger.warn(`export ${String(job?.data?.id)}: ${err.message}`));
    return {
      enqueue: async (j) => {
        await queue.add('export', j, { attempts: 5, backoff: { type: 'exponential', delay: 500 }, removeOnComplete: 1000, removeOnFail: 1000 });
      },
      close: async () => {
        await worker.close();
        await queue.close();
      },
    };
  }

  // ------------------------------------------------------------ requests

  async create(input: CreateExportInput): Promise<ExportJobDto> {
    const scope = this.reports.scope(input.params.locationId, 'reports.export');
    if (scope !== 'all' && !scope.length) {
      throw AppError.forbidden(ERROR_CODES.PERMISSION_DENIED, 'Missing permission: reports.export', { permission: 'reports.export' });
    }
    const { tenantId, userId } = this.tenantDb.context();
    const row = await this.tenantDb
      .db()
      .insertInto('exportJobs')
      .values({
        tenantId,
        report: input.report,
        format: input.format,
        locale: input.locale,
        params: JSON.stringify(input.params),
        requestedBy: userId!,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({
      action: 'report.export',
      entityType: 'export_job',
      entityId: row.id,
      locationId: input.params.locationId ?? null,
      after: input,
    });
    if (this.queue) await this.queue.enqueue({ tenantId, id: row.id });
    else setTimeout(() => void this.drain().catch((e: unknown) => this.logger.error(e)), 150).unref();
    return this.get(row.id);
  }

  async list(): Promise<ExportJobDto[]> {
    const { userId } = this.tenantDb.context();
    const rows = await this.tenantDb
      .db()
      .selectFrom('exportJobs')
      .selectAll()
      .where('requestedBy', '=', userId!)
      .orderBy('createdAt', 'desc')
      .limit(20)
      .execute();
    return rows.map(toDto);
  }

  async get(id: string): Promise<ExportJobDto> {
    return toDto(await this.own(id));
  }

  async download(id: string): Promise<{ data: Buffer; fileName: string; contentType: string }> {
    const job = await this.own(id);
    if (job.status !== 'done' || !job.fileKey) throw AppError.invalidState(`The export is ${job.status}`);
    return { data: await this.storage.get(job.fileKey), fileName: job.fileName ?? `export.${job.format}`, contentType: CONTENT_TYPES[job.format] };
  }

  private async own(id: string) {
    const { userId } = this.tenantDb.context();
    const job = await this.tenantDb.db().selectFrom('exportJobs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!job || job.requestedBy !== userId) throw AppError.notFound('Export');
    return job;
  }

  // ------------------------------------------------------------ worker

  /** Runs queued jobs until none is left. Returns how many ran. Concurrent calls share one drain. */
  drain(): Promise<number> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      let n = 0;
      try {
        while (await this.runOne()) n++;
      } finally {
        this.draining = undefined;
      }
      return n;
    })();
    return this.draining;
  }

  /** Claims one queued job (or the given one) and runs it. false = nothing to claim. */
  private async runOne(jobId?: string): Promise<boolean> {
    const claimed = await this.claim(jobId);
    if (!claimed) return false;
    try {
      await this.tenantDb.run(
        claimed.tenantId,
        async () => {
          this.tenantDb.context().grants = await this.access.load(claimed.requestedBy);
          await this.build(claimed.id);
        },
        { userId: claimed.requestedBy },
      );
    } catch (e) {
      const message =
        e instanceof AppError ? String((e.getResponse() as { message?: string }).message ?? e.message) : e instanceof Error ? e.message : String(e);
      this.logger.warn(`export ${claimed.id} failed: ${message}`);
      await this.tenantDb.run(claimed.tenantId, async (trx) => {
        await trx
          .updateTable('exportJobs')
          .set({ status: 'failed', error: message.slice(0, 500), finishedAt: new Date() })
          .where('id', '=', claimed.id)
          .execute();
      });
    }
    return true;
  }

  private async claim(jobId?: string): Promise<ClaimedJob | undefined> {
    const pick = jobId
      ? sql`select id from export_jobs where id = ${jobId} and status = 'queued' for update skip locked`
      : sql`select id from export_jobs
            where status = 'queued' or (status = 'running' and started_at < now() - interval '10 minutes')
            order by created_at for update skip locked limit 1`;
    const { rows } = await sql<ClaimedJob>`
      update export_jobs set status = 'running', started_at = now()
      where id = (${pick})
      returning tenant_id, id, requested_by`.execute(this.platformDb.kysely);
    return rows[0];
  }

  private async build(id: string): Promise<void> {
    const db = this.tenantDb.db();
    const job = await db.selectFrom('exportJobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const params = job.params as unknown as ReportParams;
    const key = job.report as ReportKey;
    const report = await this.reports.run(key, params, job.locale, 'reports.export');
    const tenant = await db.selectFrom('tenants').select('name').executeTakeFirst();
    let scopeLabel = job.locale === 'ar' ? 'كل الفروع المتاحة لك' : 'All locations in your scope';
    if (params.locationId) {
      const l = await db.selectFrom('locations').select(['code', 'nameAr', 'nameEn']).where('id', '=', params.locationId).executeTakeFirst();
      if (l) scopeLabel = `${l.code} - ${job.locale === 'ar' ? l.nameAr : l.nameEn}`;
    }
    const meta = {
      companyName: tenant?.name ?? '',
      locale: job.locale,
      generatedAt: new Date(),
      scopeLabel,
      dated: ReportsService.definition(key).dated,
    };
    const data = job.format === 'pdf' ? await renderPdf(report, meta) : await renderXlsx(report, meta);
    const { tenantId } = this.tenantDb.context();
    const fileKey = `${tenantId}/exports/${id}.${job.format}`;
    await this.storage.put(fileKey, data);
    await db
      .updateTable('exportJobs')
      .set({
        status: 'done',
        fileKey,
        fileName: `${key}_${params.from}_${params.to}.${job.format}`,
        sizeBytes: data.length,
        rowCount: report.rows.length,
        finishedAt: new Date(),
        error: null,
      })
      .where('id', '=', id)
      .execute();
  }
}

function toDto(r: {
  id: string;
  report: string;
  format: 'xlsx' | 'pdf';
  locale: 'ar' | 'en';
  params: unknown;
  status: ExportJobDto['status'];
  fileName: string | null;
  sizeBytes: number | null;
  rowCount: number | null;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}): ExportJobDto {
  return {
    id: r.id,
    report: r.report as ReportKey,
    format: r.format,
    locale: r.locale,
    params: r.params as ReportParams,
    status: r.status,
    fileName: r.fileName,
    sizeBytes: r.sizeBytes,
    rowCount: r.rowCount,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}
