import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Ip, Post, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  AUTH_COOKIE_MODE_HEADER,
  ERROR_CODES,
  loginSchema,
  REFRESH_COOKIE,
  refreshRequestSchema,
  type AuthTokens,
  type LoginInput,
  type RefreshRequest,
} from '@mbr/shared';
import { AppError } from '../common/app-error';
import { Public } from '../common/public.decorator';
import { CurrentAuth, type RequestAuth } from '../common/request-auth';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AuthService } from './auth.service';

/** Reads one cookie from the raw header (no cookie-parser dependency for a single value). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/**
 * Two ways to hold the refresh token:
 *  - cookie mode (back office): the client sends `x-auth-mode: cookie`; the
 *    token is set as an httpOnly, SameSite=Strict cookie scoped to /api/v1/auth
 *    and is NOT returned in the body, so page scripts can never read it.
 *  - body mode (POS till, API clients, tests): unchanged from M1.
 */
@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private cookieMode(mode: string | undefined): boolean {
    return mode === 'cookie';
  }

  private deliver(res: Response, tokens: AuthTokens, cookie: boolean): AuthTokens {
    if (!cookie) return tokens;
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: this.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
    return { ...tokens, refreshToken: '' };
  }

  private clearCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth', httpOnly: true, sameSite: 'strict', secure: this.config.NODE_ENV === 'production' });
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Ip() ip: string,
    @Headers(AUTH_COOKIE_MODE_HEADER) mode: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.deliver(res, await this.auth.login(body, ip ?? null), this.cookieMode(mode));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body(new ZodValidationPipe(refreshRequestSchema)) body: RefreshRequest,
    @Headers('cookie') cookies: string | undefined,
    @Headers(AUTH_COOKIE_MODE_HEADER) mode: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const fromCookie = !body.refreshToken;
    const token = body.refreshToken ?? readCookie(cookies, REFRESH_COOKIE);
    if (!token) throw new AppError(HttpStatus.UNAUTHORIZED, ERROR_CODES.TOKEN_INVALID, 'No refresh token');
    try {
      return this.deliver(res, await this.auth.refresh(token), fromCookie || this.cookieMode(mode));
    } catch (e) {
      if (fromCookie) this.clearCookie(res);
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Body(new ZodValidationPipe(refreshRequestSchema)) body: RefreshRequest,
    @Headers('cookie') cookies: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const token = body.refreshToken ?? readCookie(cookies, REFRESH_COOKIE);
    if (token) await this.auth.logout(token);
    this.clearCookie(res);
  }

  /** The signed-in user, their tenant/plan and effective grants (drives the UI). */
  @Get('me')
  me(@CurrentAuth() auth: RequestAuth) {
    return this.auth.me(auth.userId);
  }
}
