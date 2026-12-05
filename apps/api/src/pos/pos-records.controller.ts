import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { SaleQuery, saleQuerySchema, SalesService } from './sales.service';
import { ShiftQuery, shiftQuerySchema, ShiftsService } from './shifts.service';

/** Back-office views over what the tills recorded (read-only: sales are append-only). */
@Controller()
export class PosRecordsController {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly sales: SalesService,
  ) {}

  @Get('shifts')
  @RequirePermission('pos.monitor')
  listShifts(@Query(new ZodValidationPipe(shiftQuerySchema)) q: ShiftQuery) {
    return this.shifts.list(q);
  }

  @Get('shifts/:id')
  @RequirePermission('pos.monitor')
  shift(@Param('id', ParseUUIDPipe) id: string) {
    return this.shifts.get(id);
  }

  @Get('sales')
  @RequirePermission('pos.monitor')
  listSales(@Query(new ZodValidationPipe(saleQuerySchema)) q: SaleQuery) {
    return this.sales.list(q);
  }

  @Get('sales/:id')
  @RequirePermission('pos.monitor')
  sale(@Param('id', ParseUUIDPipe) id: string) {
    return this.sales.get(id);
  }

  /** Data for reprinting a receipt (rendered with the tenant's current receipt settings). */
  @Get('sales/:id/receipt')
  @RequirePermission('pos.monitor')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.sales.receipt(id);
  }
}
