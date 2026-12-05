import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  cashListQuerySchema,
  closePeriodSchema,
  confirmRemittanceSchema,
  createExpenseSchema,
  expenseCategorySchema,
  expenseLimitSchema,
  expenseQuerySchema,
  RECEIPT_MAX_BYTES,
  resubmitRemittanceSchema,
  updateExpenseSchema,
  type CashListQuery,
  type ClosePeriodInput,
  type ConfirmRemittanceInput,
  type CreateExpenseInput,
  type ExpenseCategoryInput,
  type ExpenseLimitInput,
  type ExpenseQuery,
  type ResubmitRemittanceInput,
  type UpdateExpenseInput,
} from '@mbr/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { CashboxService } from './cashbox.service';
import { ExpensesService, type UploadedReceipt } from './expenses.service';

const receiptUpload = FileInterceptor('receipt', { limits: { fileSize: RECEIPT_MAX_BYTES, files: 1 } });

/** Scope checks (which branch) happen in the services with AccessService.assertAt. */
@Controller()
export class CashController {
  constructor(private readonly cashbox: CashboxService) {}

  @Get('cashboxes')
  cashboxes() {
    return this.cashbox.cashboxes();
  }

  @Get('cashboxes/:locationId')
  cashboxOf(@Param('locationId', ParseUUIDPipe) locationId: string) {
    return this.cashbox.cashbox(locationId);
  }

  @Post('cashboxes/:locationId/close')
  @HttpCode(200)
  @RequirePermission('cashbox.remit', { locationParam: 'locationId' })
  close(@Param('locationId', ParseUUIDPipe) locationId: string, @Body(new ZodValidationPipe(closePeriodSchema)) body: ClosePeriodInput) {
    return this.cashbox.close(locationId, body);
  }

  @Get('cashbox-periods')
  periods(@Query(new ZodValidationPipe(cashListQuerySchema)) q: CashListQuery) {
    return this.cashbox.periods(q);
  }

  @Get('cashbox-periods/:id')
  period(@Param('id', ParseUUIDPipe) id: string) {
    return this.cashbox.period(id);
  }

  @Get('remittances')
  remittances(@Query(new ZodValidationPipe(cashListQuerySchema)) q: CashListQuery) {
    return this.cashbox.remittances(q);
  }

  @Get('remittances/:id')
  remittance(@Param('id', ParseUUIDPipe) id: string) {
    return this.cashbox.remittance(id);
  }

  @Post('remittances/:id/resubmit')
  @HttpCode(200)
  resubmit(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(resubmitRemittanceSchema)) body: ResubmitRemittanceInput) {
    return this.cashbox.resubmit(id, body);
  }

  @Post('remittances/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.cashbox.cancel(id);
  }

  @Post('remittances/:id/confirm')
  @HttpCode(200)
  @RequirePermission('cashbox.confirm')
  confirm(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(confirmRemittanceSchema)) body: ConfirmRemittanceInput) {
    return this.cashbox.confirm(id, body);
  }
}

@Controller()
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get('expense-categories')
  categories() {
    return this.expenses.categories();
  }

  @Post('expense-categories')
  @RequirePermission('settings.manage')
  createCategory(@Body(new ZodValidationPipe(expenseCategorySchema)) body: ExpenseCategoryInput) {
    return this.expenses.createCategory(body);
  }

  @Patch('expense-categories/:id')
  @RequirePermission('settings.manage')
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(expenseCategorySchema.partial())) body: Partial<ExpenseCategoryInput>,
  ) {
    return this.expenses.updateCategory(id, body);
  }

  @Get('expense-limits')
  limits() {
    return this.expenses.limits();
  }

  @Put('expense-limits/:locationId')
  @RequirePermission('settings.manage')
  putLimit(@Param('locationId', ParseUUIDPipe) locationId: string, @Body(new ZodValidationPipe(expenseLimitSchema)) body: ExpenseLimitInput) {
    return this.expenses.putLimit(locationId, body);
  }

  @Get('expenses')
  list(@Query(new ZodValidationPipe(expenseQuerySchema)) q: ExpenseQuery) {
    return this.expenses.list(q);
  }

  /** JSON or multipart/form-data (fields + optional `receipt` file). */
  @Post('expenses')
  @RequirePermission('expenses.record')
  @UseInterceptors(receiptUpload)
  create(@Body(new ZodValidationPipe(createExpenseSchema)) body: CreateExpenseInput, @UploadedFile() receipt?: UploadedReceipt) {
    return this.expenses.create(body, receipt);
  }

  @Get('expenses/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(id);
  }

  @Patch('expenses/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateExpenseSchema)) body: UpdateExpenseInput) {
    return this.expenses.update(id, body);
  }

  @Post('expenses/:id/resubmit')
  @HttpCode(200)
  resubmit(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.resubmit(id);
  }

  @Post('expenses/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.cancel(id);
  }

  @Post('expenses/:id/receipt')
  @HttpCode(200)
  @UseInterceptors(receiptUpload)
  attach(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() receipt?: UploadedReceipt) {
    if (!receipt) return this.expenses.get(id);
    return this.expenses.attachReceipt(id, receipt);
  }

  @Get('expenses/:id/receipt')
  async receipt(@Param('id', ParseUUIDPipe) id: string) {
    const r = await this.expenses.receipt(id);
    return new StreamableFile(r.data, { type: r.contentType, disposition: `inline; filename*=UTF-8''${encodeURIComponent(r.fileName)}` });
  }
}
