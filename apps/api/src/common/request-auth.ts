import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Identity attached to the request by `JwtAuthGuard`. */
export interface RequestAuth {
  userId: string;
  tenantId: string;
}

export type AuthedRequest = Request & { auth?: RequestAuth };

export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestAuth => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new Error('CurrentAuth used on an unauthenticated route');
  return req.auth;
});
