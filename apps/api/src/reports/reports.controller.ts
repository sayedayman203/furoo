import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { createExportSchema, REPORT_KEYS, reportParamsSchema, type CreateExportInput, type ReportKey, type ReportParams } from '@mbr/shared';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { DashboardService } from './dashboard.service';
import { ExportsService } from './exports.service';
import { ReportsService } from './reports.service';

const runQuerySchema = reportParamsSchema.and(z.object({ locale: z.enum(['ar', 'en']).default('ar') }));

@Controller()
export class ReportsController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly reports: ReportsService,
    private readonly exportsService: ExportsService,
  ) {}

  @Get('dashboard')
  @RequirePermission('reports.view')
  getDashboard() {
    return this.dashboard.get();
  }

  @Get('reports/run/:key')
  @RequirePermission('reports.view')
  run(
    @Param('key', new ZodValidationPipe(z.enum(REPORT_KEYS))) key: ReportKey,
    @Query(new ZodValidationPipe(runQuerySchema)) q: ReportParams & { locale: 'ar' | 'en' },
  ) {
    const { locale, ...params } = q;
    return this.reports.run(key, params, locale);
  }

  @Post('exports')
  @RequirePermission('reports.export')
  createExport(@Body(new ZodValidationPipe(createExportSchema)) body: CreateExportInput) {
    return this.exportsService.create(body);
  }

  @Get('exports')
  listExports() {
    return this.exportsService.list();
  }

  @Get('exports/:id')
  getExport(@Param('id', ParseUUIDPipe) id: string) {
    return this.exportsService.get(id);
  }

  @Get('exports/:id/download')
  async download(@Param('id', ParseUUIDPipe) id: string) {
    const f = await this.exportsService.download(id);
    return new StreamableFile(f.data, { type: f.contentType, disposition: `attachment; filename="${f.fileName}"` });
  }
}
