import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES, type AuthTokens, type LoginInput, type MeResponse } from '@mbr/shared';
import { sql } from 'kysely';
import { AppError } from '../common/app-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../rbac/access.service';
import { PlanService } from '../tenancy/plan.service';
import type { AccessTokenClaims } from './jwt-auth.guard';
import { hashPassword, verifyPassword } from './password';

/** Hash verified when the email is unknown, so response time does not reveal it. */
let dummyHash: Promise<string> | undefined;

/**
 * Refresh tokens are opaque: `<tenantId>.<tokenId>.<secret>`. Only a SHA-256 of
 * the secret is stored. Each use rotates the token; presenting an already-used
 * token revokes its whole family (stolen-token replay detection).
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly jwt: JwtService,
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly plans: PlanService,
  ) {}

  async login(input: LoginInput, ip: string | null): Promise<AuthTokens> {
    const tenant = await this.tenantDb.resolveTenant(input.tenant);
    if (!tenant) {
      await verifyPassword(input.password, await (dummyHash ??= hashPassword('dummy-password')));
      throw this.invalidCredentials();
    }
    if (tenant.status !== 'active') {
      throw AppError.forbidden(ERROR_CODES.TENANT_SUSPENDED, 'This company account is suspended');
    }

    return this.tenantDb.run(
      tenant.id,
      async (trx) => {
        const user = await trx
          .selectFrom('users')
          .select(['id', 'passwordHash', 'isActive'])
          .where(sql<string>`lower(email)`, '=', input.email)
          .executeTakeFirst();

        const ok = await verifyPassword(input.password, user?.passwordHash ?? (await (dummyHash ??= hashPassword('dummy-password'))));
        if (!user || !ok || !user.isActive) throw this.invalidCredentials();

        await trx.updateTable('users').set({ lastLoginAt: new Date() }).where('id', '=', user.id).execute();
        this.tenantDb.context().userId = user.id;
        await this.audit.record({ action: 'auth.login', entityType: 'user', entityId: user.id });
        return this.issue(tenant.id, user.id, randomUUID());
      },
      { ip },
    );
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const parsed = parseRefreshToken(refreshToken);
    if (!parsed) throw this.invalidToken();

    const result = await this.tenantDb.run(parsed.tenantId, async (trx) => {
      const row = await trx
        .selectFrom('refreshTokens as rt')
        .innerJoin('users as u', 'u.id', 'rt.userId')
        .select(['rt.id', 'rt.userId', 'rt.familyId', 'rt.tokenHash', 'rt.expiresAt', 'rt.revokedAt', 'u.isActive'])
        .where('rt.id', '=', parsed.tokenId)
        .executeTakeFirst();
      if (!row || !safeEqual(row.tokenHash, sha256(parsed.secret))) return { error: true as const };

      if (row.revokedAt) {
        // Replay of a rotated token: assume theft, kill the family.
        await trx
          .updateTable('refreshTokens')
          .set({ revokedAt: new Date() })
          .where('familyId', '=', row.familyId)
          .where('revokedAt', 'is', null)
          .execute();
        return { error: true as const };
      }
      if (row.expiresAt < new Date() || !row.isActive) return { error: true as const };

      await trx.updateTable('refreshTokens').set({ revokedAt: new Date() }).where('id', '=', row.id).execute();
      return { tokens: await this.issue(parsed.tenantId, row.userId, row.familyId) };
    });

    // The family revocation above must commit, so the error is thrown after the transaction.
    if ('error' in result) throw this.invalidToken();
    return result.tokens;
  }

  async logout(refreshToken: string): Promise<void> {
    const parsed = parseRefreshToken(refreshToken);
    if (!parsed) return;
    await this.tenantDb.run(parsed.tenantId, async (trx) => {
      const row = await trx.selectFrom('refreshTokens').select(['familyId', 'tokenHash']).where('id', '=', parsed.tokenId).executeTakeFirst();
      if (!row || !safeEqual(row.tokenHash, sha256(parsed.secret))) return;
      await trx
        .updateTable('refreshTokens')
        .set({ revokedAt: new Date() })
        .where('familyId', '=', row.familyId)
        .where('revokedAt', 'is', null)
        .execute();
    });
  }

  /** Runs inside the request's tenant transaction. */
  async me(userId: string): Promise<MeResponse> {
    const user = await this.tenantDb
      .db()
      .selectFrom('users')
      .select(['id', 'email', 'fullName', 'locale'])
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    const plan = await this.plans.currentPlan();
    return {
      user,
      tenant: { id: plan.tenantId, slug: plan.slug, name: plan.tenantName, planCode: plan.code, features: plan.features },
      grants: this.access.current().toSessionGrants(),
    };
  }

  /** Must run inside a tenant transaction for `tenantId`. */
  private async issue(tenantId: string, userId: string, familyId: string): Promise<AuthTokens> {
    const claims: AccessTokenClaims = { sub: userId, tid: tenantId };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: this.config.JWT_ACCESS_TTL_SECONDS });

    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    const { id } = await this.tenantDb
      .db()
      .insertInto('refreshTokens')
      .values({ tenantId, userId, familyId, tokenHash: sha256(secret), expiresAt })
      .returning('id')
      .executeTakeFirstOrThrow();

    return { accessToken, refreshToken: `${tenantId}.${id}.${secret}`, expiresIn: this.config.JWT_ACCESS_TTL_SECONDS };
  }

  private invalidCredentials(): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, ERROR_CODES.INVALID_CREDENTIALS, 'Invalid company, email or password');
  }

  private invalidToken(): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, ERROR_CODES.TOKEN_INVALID, 'Invalid or expired refresh token');
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseRefreshToken(token: string): { tenantId: string; tokenId: string; secret: string } | null {
  const [tenantId, tokenId, secret, ...rest] = token.split('.');
  if (rest.length || !tenantId || !tokenId || !secret || !UUID.test(tenantId) || !UUID.test(tokenId)) return null;
  return { tenantId, tokenId, secret };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
