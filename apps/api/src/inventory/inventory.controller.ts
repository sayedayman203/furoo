import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  countScanSchema,
  createPurchaseOrderSchema,
  createReservationSchema,
  createStockCountSchema,
  createSupplierSchema,
  createTransferSchema,
  decideApprovalSchema,
  dispatchTransferSchema,
  labelsQuerySchema,
  listQuerySchema,
  manufactureReceiptSchema,
  putWorkflowSchema,
  receivePurchaseOrderSchema,
  receiveTransferSchema,
  reservationQuerySchema,
  stockQuerySchema,
  supplierPaymentSchema,
  transferQuerySchema,
  updateTransferSchema,
  workflowProcessSchema,
  type CountScanInput,
  type CreatePurchaseOrderInput,
  type CreateReservationInput,
  type CreateStockCountInput,
  type CreateSupplierInput,
  type CreateTransferInput,
  type DecideApprovalInput,
  type DispatchTransferInput,
  type LabelsQuery,
  type ListQuery,
  type ManufactureReceiptInput,
  type PutWorkflowInput,
  type ReceivePurchaseOrderInput,
  type ReceiveTransferInput,
  type ReservationQuery,
  type StockQuery,
  type SupplierPaymentInput,
  type TransferQuery,
  type UpdateTransferInput,
  type WorkflowProcess,
} from '@mbr/shared';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { PoQuery, poQuerySchema, PurchasingService, ReceiptQuery, receiptQuerySchema } from './purchasing.service';
import { ReservationsService } from './reservations.service';
import { CountQuery, countQuerySchema, StockCountsService } from './stock-counts.service';
import { MovementQuery, movementQuerySchema, ReportQuery, reportQuerySchema, StockQueryService } from './stock-query.service';
import { TransfersService } from './transfers.service';
import { WorkflowService } from './workflow.service';

const reasonSchema = z.object({ reason: z.string().trim().max(500).optional() });
type ReasonInput = z.infer<typeof reasonSchema>;

/**
 * Routes whose permission depends on the document's locations (transfers,
 * reservations, counts) only require a login here; the services check the
 * exact permission at the exact location (AccessService.assertAt).
 */
@Controller()
export class InventoryController {
  constructor(private readonly stock: StockQueryService) {}

  @Get('stock')
  @RequirePermission('inventory.view')
  list(@Query(new ZodValidationPipe(stockQuerySchema)) q: StockQuery) {
    return this.stock.stock(q);
  }

  @Get('variants/lookup')
  @RequirePermission('inventory.view')
  lookup(@Query('search') search = '') {
    return this.stock.findVariants(String(search).slice(0, 100));
  }

  @Get('stock/summary')
  @RequirePermission('inventory.view')
  summary() {
    return this.stock.summary();
  }

  @Get('stock/movements')
  @RequirePermission('inventory.view')
  movements(@Query(new ZodValidationPipe(movementQuerySchema)) q: MovementQuery) {
    return this.stock.movements(q);
  }

  @Get('reports/low-stock')
  @RequirePermission('inventory.view')
  lowStock(@Query(new ZodValidationPipe(reportQuerySchema)) q: ReportQuery) {
    return this.stock.lowStock(q);
  }

  @Get('reports/slow-moving')
  @RequirePermission('inventory.view')
  slowMoving(@Query(new ZodValidationPipe(reportQuerySchema)) q: ReportQuery) {
    return this.stock.slowMoving(q);
  }

  @Get('labels')
  labels(@Query(new ZodValidationPipe(labelsQuerySchema)) q: LabelsQuery) {
    return this.stock.labels(q);
  }
}

@Controller()
export class PurchasingController {
  constructor(private readonly purchasing: PurchasingService) {}

  @Get('suppliers')
  @RequirePermission('purchases.manage')
  suppliers(@Query(new ZodValidationPipe(listQuerySchema)) q: ListQuery) {
    return this.purchasing.suppliers(q);
  }

  @Post('suppliers')
  @RequirePermission('suppliers.manage')
  createSupplier(@Body(new ZodValidationPipe(createSupplierSchema)) body: CreateSupplierInput) {
    return this.purchasing.createSupplier(body);
  }

  @Post('suppliers/:id/payments')
  @RequirePermission('suppliers.manage')
  payment(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(supplierPaymentSchema)) body: SupplierPaymentInput) {
    return this.purchasing.recordPayment(id, body);
  }

  @Get('purchase-orders')
  orders(@Query(new ZodValidationPipe(poQuerySchema)) q: PoQuery) {
    return this.purchasing.orders(q);
  }

  @Post('purchase-orders')
  @RequirePermission('purchases.manage')
  createOrder(@Body(new ZodValidationPipe(createPurchaseOrderSchema)) body: CreatePurchaseOrderInput) {
    return this.purchasing.createOrder(body);
  }

  @Get('purchase-orders/:id')
  order(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.getOrder(id);
  }

  @Post('purchase-orders/:id/receive')
  @HttpCode(200)
  @RequirePermission('purchases.manage')
  receive(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(receivePurchaseOrderSchema)) body: ReceivePurchaseOrderInput) {
    return this.purchasing.receiveOrder(id, body);
  }

  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('purchases.manage')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.cancelOrder(id);
  }

  @Get('goods-receipts')
  receipts(@Query(new ZodValidationPipe(receiptQuerySchema)) q: ReceiptQuery) {
    return this.purchasing.receipts(q);
  }

  @Get('goods-receipts/:id')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.getReceipt(id);
  }

  @Post('goods-receipts/manufacture')
  @RequirePermission('purchases.manage')
  manufacture(@Body(new ZodValidationPipe(manufactureReceiptSchema)) body: ManufactureReceiptInput) {
    return this.purchasing.manufactureReceipt(body);
  }
}

@Controller()
export class TransfersController {
  constructor(
    private readonly transfers: TransfersService,
    private readonly reservations: ReservationsService,
  ) {}

  @Get('transfers')
  list(@Query(new ZodValidationPipe(transferQuerySchema)) q: TransferQuery) {
    return this.transfers.list(q);
  }

  @Post('transfers')
  @RequirePermission('transfers.request')
  create(@Body(new ZodValidationPipe(createTransferSchema)) body: CreateTransferInput) {
    return this.transfers.create(body);
  }

  @Get('transfers/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.get(id);
  }

  @Put('transfers/:id')
  @RequirePermission('transfers.request')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateTransferSchema)) body: UpdateTransferInput) {
    return this.transfers.update(id, body);
  }

  @Post('transfers/:id/submit')
  @HttpCode(200)
  @RequirePermission('transfers.request')
  submit(@Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.submit(id);
  }

  @Post('transfers/:id/dispatch')
  @HttpCode(200)
  @RequirePermission('transfers.dispatch')
  dispatch(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(dispatchTransferSchema)) body: DispatchTransferInput) {
    return this.transfers.dispatch(id, body ?? {});
  }

  @Post('transfers/:id/receive')
  @HttpCode(200)
  receive(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(receiveTransferSchema)) body: ReceiveTransferInput) {
    return this.transfers.receive(id, body);
  }

  @Post('transfers/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) body: ReasonInput) {
    return this.transfers.cancel(id, body?.reason);
  }

  @Get('reservations')
  reservationsList(@Query(new ZodValidationPipe(reservationQuerySchema)) q: ReservationQuery) {
    return this.reservations.list(q);
  }

  @Post('reservations')
  @RequirePermission('transfers.request')
  createReservation(@Body(new ZodValidationPipe(createReservationSchema)) body: CreateReservationInput) {
    return this.reservations.create(body);
  }

  @Get('reservations/:id')
  reservation(@Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.get(id);
  }

  @Post('reservations/:id/resubmit')
  @HttpCode(200)
  @RequirePermission('transfers.request')
  resubmit(@Param('id', ParseUUIDPipe) id: string) {
    return this.reservations.resubmit(id);
  }

  @Post('reservations/:id/cancel')
  @HttpCode(200)
  cancelReservation(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) body: ReasonInput) {
    return this.reservations.cancel(id, body?.reason);
  }
}

@Controller('stock-counts')
export class StockCountsController {
  constructor(private readonly counts: StockCountsService) {}

  @Get()
  list(@Query(new ZodValidationPipe(countQuerySchema)) q: CountQuery) {
    return this.counts.list(q);
  }

  @Post()
  @RequirePermission('stock_counts.run')
  create(@Body(new ZodValidationPipe(createStockCountSchema)) body: CreateStockCountInput) {
    return this.counts.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.counts.get(id);
  }

  @Post(':id/scan')
  @HttpCode(200)
  @RequirePermission('stock_counts.run')
  scan(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(countScanSchema)) body: CountScanInput) {
    return this.counts.scan(id, body);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('stock_counts.run')
  submit(@Param('id', ParseUUIDPipe) id: string) {
    return this.counts.submit(id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.counts.cancel(id);
  }
}

@Controller()
export class ApprovalsController {
  constructor(private readonly workflow: WorkflowService) {}

  @Get('approvals/inbox')
  inbox(@Query('process') process?: string) {
    const p = process ? workflowProcessSchema.parse(process) : undefined;
    return this.workflow.inbox(p);
  }

  @Get('approvals/summary')
  summary() {
    return this.workflow.inboxSummary();
  }

  @Post('approvals/:id/decide')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(decideApprovalSchema)) body: DecideApprovalInput) {
    return this.workflow.decide(id, body);
  }

  @Get('workflows')
  workflows() {
    return this.workflow.getAll();
  }

  @Put('workflows/:process')
  @RequirePermission('workflows.manage')
  putWorkflow(
    @Param('process', new ZodValidationPipe(workflowProcessSchema)) process: WorkflowProcess,
    @Body(new ZodValidationPipe(putWorkflowSchema)) body: PutWorkflowInput,
  ) {
    return this.workflow.put(process, body);
  }
}
