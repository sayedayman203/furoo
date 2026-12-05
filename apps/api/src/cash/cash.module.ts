import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { PosModule } from '../pos/pos.module';
import { SettingsModule } from '../settings/settings.module';
import { StorageModule } from '../storage/storage.module';
import { CashController, ExpensesController } from './cash.controller';
import { CashboxService } from './cashbox.service';
import { ExpensesService } from './expenses.service';

/** Milestone 4: branch cashbox periods, remittances and expenses. */
@Module({
  imports: [SettingsModule, PosModule, InventoryModule, StorageModule],
  controllers: [CashController, ExpensesController],
  providers: [CashboxService, ExpensesService],
  exports: [CashboxService],
})
export class CashModule {}
