import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { registerDeviceSchema, syncRequestSchema, type RegisterDeviceInput, type SyncRequest } from '@mbr/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { AlertQuery, alertQuerySchema, AlertsService } from './alerts.service';
import { DeviceQuery, deviceQuerySchema, DevicesService } from './devices.service';
import { CatalogQuery, catalogQuerySchema, PosCatalogService } from './pos-catalog.service';
import { LookupQuery, lookupQuerySchema, SalesService } from './sales.service';
import { SyncService } from './sync.service';

/**
 * Endpoints used by the till app (apps/pos) and the back office's till pages.
 * Location scope is checked in the services, because the location comes from
 * the till record rather than from the URL.
 */
@Controller('pos')
export class PosController {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
    private readonly devices: DevicesService,
    private readonly catalog: PosCatalogService,
    private readonly sync: SyncService,
    private readonly sales: SalesService,
    private readonly alerts: AlertsService,
  ) {}

  /** Branches where the caller may run a till (device setup screen). */
  @Get('branches')
  @RequirePermission('pos.sell')
  async branches() {
    const scope = this.access.current().locationsFor('pos.sell');
    let q = this.tenantDb
      .db()
      .selectFrom('locations')
      .select(['id', 'code', 'nameEn', 'nameAr', 'currency'])
      .where('type', '=', 'branch')
      .where('isActive', '=', true);
    if (scope !== 'all') {
      if (!scope.length) return [];
      q = q.where('id', 'in', scope);
    }
    return q.orderBy('code').execute();
  }

  @Post('devices')
  @RequirePermission('pos.sell')
  register(@Body(new ZodValidationPipe(registerDeviceSchema)) body: RegisterDeviceInput) {
    return this.devices.register(body);
  }

  @Get('devices')
  @RequirePermission('pos.monitor')
  listDevices(@Query(new ZodValidationPipe(deviceQuerySchema)) q: DeviceQuery) {
    return this.devices.list(q);
  }

  @Get('devices/:id')
  @RequirePermission('pos.sell')
  async device(@Param('id', ParseUUIDPipe) id: string) {
    await this.devices.requireOperable(id);
    return this.devices.get(id);
  }

  @Post('devices/:id/deactivate')
  @HttpCode(200)
  @RequirePermission('pos.monitor')
  deactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.devices.setActive(id, false);
  }

  @Post('devices/:id/activate')
  @HttpCode(200)
  @RequirePermission('pos.monitor')
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.devices.setActive(id, true);
  }

  /** Full catalogue on first call, then only rows changed since `since`. */
  @Get('devices/:id/catalog')
  @RequirePermission('pos.sell')
  catalogDelta(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(catalogQuerySchema)) q: CatalogQuery) {
    return this.catalog.delta(id, q);
  }

  /** Batched, idempotent ingestion of the till's outbox. An empty batch is a heartbeat. */
  @Post('sync')
  @HttpCode(200)
  @RequirePermission('pos.sell')
  ingest(@Body(new ZodValidationPipe(syncRequestSchema)) body: SyncRequest) {
    return this.sync.ingest(body);
  }

  /** Find the original sale for a return or exchange (online only). */
  @Get('sales/lookup')
  async lookup(@Query(new ZodValidationPipe(lookupQuerySchema)) q: LookupQuery) {
    const device = await this.devices.requireOperable(q.deviceId);
    return this.sales.lookup(q, device);
  }

  @Get('customers')
  @RequirePermission('customers.view')
  async customer(@Query('mobile') mobile?: string) {
    if (!mobile) return null;
    const row = await this.tenantDb
      .db()
      .selectFrom('customers')
      .select(['id', 'name', 'mobile'])
      .where('mobile', '=', mobile.trim())
      .executeTakeFirst();
    return row ?? null;
  }

  /** pos.monitor sees every alert of its locations; inventory.view sees the stock ones (checked in the service). */
  @Get('alerts')
  listAlerts(@Query(new ZodValidationPipe(alertQuerySchema)) q: AlertQuery) {
    return this.alerts.list(q);
  }

  @Post('alerts/:id/resolve')
  @HttpCode(204)
  resolve(@Param('id', ParseUUIDPipe) id: string) {
    return this.alerts.resolve(id);
  }
}
