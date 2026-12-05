import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CashModule } from './cash/cash.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { CatalogModule } from './catalog/catalog.module';
import { PgErrorsFilter } from './common/pg-errors.filter';
import type { AppConfig } from './config/config';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health.controller';
import { InventoryModule } from './inventory/inventory.module';
import { LocationsModule } from './locations/locations.module';
import { PosModule } from './pos/pos.module';
import { PlatformModule } from './platform/platform.module';
import { RbacModule } from './rbac/rbac.module';
import { ReportsModule } from './reports/reports.module';
import { SettingsModule } from './settings/settings.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { TenantRequestInterceptor } from './tenancy/tenant-request.interceptor';
import { UsersModule } from './users/users.module';

export function createAppModule(config?: AppConfig) {
  @Module({
    imports: [
      ConfigModule.forRoot(config),
      ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
      DatabaseModule,
      TenancyModule,
      AuditModule,
      RbacModule,
      AuthModule,
      PlatformModule,
      SettingsModule,
      LocationsModule,
      UsersModule,
      CatalogModule,
      PosModule,
      InventoryModule,
      CashModule,
      ReportsModule,
    ],
    controllers: [HealthController],
    providers: [
      // Order matters: authenticate (guard) -> tenant transaction + authorise (interceptor).
      { provide: APP_GUARD, useExisting: JwtAuthGuard },
      { provide: APP_INTERCEPTOR, useClass: TenantRequestInterceptor },
      { provide: APP_FILTER, useClass: PgErrorsFilter },
    ],
  })
  class AppModule {}
  return AppModule;
}
