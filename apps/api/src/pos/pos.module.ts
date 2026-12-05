import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { AlertsService } from './alerts.service';
import { DevicesService } from './devices.service';
import { PosCatalogService } from './pos-catalog.service';
import { PosRecordsController } from './pos-records.controller';
import { PosController } from './pos.controller';
import { SalesService } from './sales.service';
import { ShiftsService } from './shifts.service';
import { StockService } from './stock.service';
import { SyncService } from './sync.service';

/** Milestone 2: tills, shifts, sales/returns/exchanges and offline sync. */
@Module({
  imports: [SettingsModule],
  controllers: [PosController, PosRecordsController],
  providers: [AlertsService, DevicesService, PosCatalogService, SalesService, ShiftsService, StockService, SyncService],
  exports: [StockService, AlertsService, ShiftsService],
})
export class PosModule {}
