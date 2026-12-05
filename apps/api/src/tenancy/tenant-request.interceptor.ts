import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES, getPermission } from '@mbr/shared';
import type { Request } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import { AppError } from '../common/app-error';
import { IS_PUBLIC } from '../common/public.decorator';
import type { AuthedRequest } from '../common/request-auth';
import { TenantDb } from '../database/tenant-db.service';
import { AccessService } from '../rbac/access.service';
import { PermissionRequirement, REQUIRED_PERMISSION } from '../rbac/require-permission.decorator';

/**
 * Runs every authenticated request inside ONE database transaction bound to the
 * caller's tenant (Postgres RLS does the isolation), then authorises it:
 *
 *   1. open transaction, `set_config('app.tenant_id', <jwt tid>, true)`
 *   2. load the user's grants inside that transaction (fresh every request)
 *   3. enforce @RequirePermission (+ location scope when a param is named)
 *   4. run the handler; commit on success, roll back on any error
 *
 * Authorisation lives here rather than in a guard because guards run before
 * interceptors and would need a second transaction just to read grants.
 */
@Injectable()
export class TenantRequestInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenantDb: TenantDb,
    private readonly access: AccessService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return next.handle();

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.auth;
    if (!auth) return next.handle(); // JwtAuthGuard already rejected unauthenticated calls

    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(REQUIRED_PERMISSION, [ctx.getHandler(), ctx.getClass()]);

    return from(
      this.tenantDb.run(
        auth.tenantId,
        async () => {
          const grants = await this.access.load(auth.userId);
          this.tenantDb.context().grants = grants;
          if (requirement) this.authorise(requirement, grants, req);
          return lastValueFrom(next.handle(), { defaultValue: undefined });
        },
        { userId: auth.userId, ip: req.ip ?? null },
      ),
    );
  }

  private authorise(req: PermissionRequirement, grants: ReturnType<AccessService['current']>, httpReq: Request): void {
    if (!grants.has(req.permission)) {
      throw AppError.forbidden(ERROR_CODES.PERMISSION_DENIED, `Missing permission: ${req.permission}`, {
        permission: req.permission,
      });
    }
    const def = getPermission(req.permission);
    if (def?.scope === 'location' && req.locationParam) {
      const raw = httpReq.params[req.locationParam];
      const locationId = typeof raw === 'string' ? raw : undefined;
      if (!locationId || !grants.canAt(req.permission, locationId)) {
        throw AppError.forbidden(ERROR_CODES.OUT_OF_SCOPE, `Permission ${req.permission} does not cover this location`, {
          permission: req.permission,
          locationId,
        });
      }
    }
  }
}
