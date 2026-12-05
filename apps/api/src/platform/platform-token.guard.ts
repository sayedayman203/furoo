import { timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@mbr/shared';
import type { Request } from 'express';
import { AppError } from '../common/app-error';
import { APP_CONFIG, AppConfig } from '../config/config';

/**
 * Protects the operator API with a static bearer secret. Placeholder until the
 * operator console gets its own users (see README roadmap).
 */
@Injectable()
export class PlatformTokenGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    const header = ctx.switchToHttp().getRequest<Request>().headers.authorization ?? '';
    const given = Buffer.from(header.replace(/^Bearer /, ''));
    const expected = Buffer.from(this.config.PLATFORM_ADMIN_TOKEN);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError(HttpStatus.UNAUTHORIZED, ERROR_CODES.TOKEN_INVALID, 'Invalid platform token');
    }
    return true;
  }
}
