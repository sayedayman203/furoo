import { Controller, Get, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../rbac/require-permission.decorator';
import { AuditQuery, auditQuerySchema, AuditService } from './audit.service';

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('audit.view')
  list(@Query(new ZodValidationPipe(auditQuerySchema)) q: AuditQuery) {
    return this.audit.list(q);
  }
}
