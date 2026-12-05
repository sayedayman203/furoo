import { Module } from '@nestjs/common';
import { PlatformDb } from '../database/platform-db.service';
import { PosModule } from '../pos/pos.module';
import { SettingsModule } from '../settings/settings.module';
import { ApprovalsController, InventoryController, PurchasingController, StockCountsController, TransfersController } from './inventory.controller';
import { PurchasingService } from './purchasing.service';
import { RefsService } from './refs.service';
import { ReservationsService } from './reservations.service';
import { StockCountsService } from './stock-counts.service';
import { StockQueryService } from './stock-query.service';
import { TransfersService } from './transfers.service';
import { WorkflowService } from './workflow.service';

/**
 * Milestone 3: stock ledger, purchasing / stock-in, transfers, reservations,
 * stock counts and the approval workflow engine they share.
 * PlatformDb is used ONLY by the reservation-expiry sweeper to find which
 * companies have due holds; the expiry itself runs inside each company's RLS
 * transaction.
 */
@Module({
  imports: [SettingsModule, PosModule],
  controllers: [InventoryController, PurchasingController, TransfersController, StockCountsController, ApprovalsController],
  providers: [
    PlatformDb,
    RefsService,
    WorkflowService,
    TransfersService,
    ReservationsService,
    PurchasingService,
    StockCountsService,
    StockQueryService,
  ],
  exports: [WorkflowService, StockQueryService, RefsService],
})
export class InventoryModule {}
