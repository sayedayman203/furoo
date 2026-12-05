import { Module } from '@nestjs/common';
import { PlatformDb } from '../database/platform-db.service';
import { InventoryModule } from '../inventory/inventory.module';
import { StorageModule } from '../storage/storage.module';
import { DashboardService } from './dashboard.service';
import { ExportsService } from './exports.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/**
 * Milestone 4: owner dashboard, reports and Excel/PDF exports.
 * PlatformDb is used ONLY by the export worker to claim the next job row;
 * the report itself is built inside the company's RLS transaction.
 */
@Module({
  imports: [InventoryModule, StorageModule],
  controllers: [ReportsController],
  providers: [PlatformDb, DashboardService, ReportsService, ExportsService],
  exports: [ExportsService],
})
export class ReportsModule {}
