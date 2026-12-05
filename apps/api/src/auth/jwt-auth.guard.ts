import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { IS_PUBLIC } from '../common/public.decorator';
import type { AuthedRequest } from '../common/request-auth';

export interface AccessTokenClaims {
  sub: string;
  tid: string;
}

/** Global guard: every route needs a valid access token unless marked @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw this.unauthorized();

    try {
      const claims = await this.jwt.verifyAsync<AccessTokenClaims>(token);
      req.auth = { userId: claims.sub, tenantId: claims.tid };
      return true;
    } catch {
      throw this.unauthorized();
    }
  }

  private unauthorized(): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, ERROR_CODES.TOKEN_INVALID, 'Missing or invalid access token');
  }
}
