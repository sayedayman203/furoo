import { Module } from '@nestjs/common';
import { PlatformDb } from '../database/platform-db.service';
import { PlatformController } from './platform.controller';
import { PlatformTokenGuard } from './platform-token.guard';
import { ProvisioningService } from './provisioning.service';

/** The only module with access to the BYPASSRLS connection. */
@Module({
  controllers: [PlatformController],
  providers: [PlatformDb, ProvisioningService, PlatformTokenGuard],
})
export class PlatformModule {}
