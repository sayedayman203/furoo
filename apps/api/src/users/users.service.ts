import { Injectable } from '@nestjs/common';
import {
  ERROR_CODES,
  type CreateUserInput,
  type ListQuery,
  type Paginated,
  type RoleAssignmentInput,
  type UpdateUserInput,
  type UserDto,
} from '@mbr/shared';
import { sql } from 'kysely';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';
import { hashPassword } from '../auth/password';
import { PlanService } from '../tenancy/plan.service';

@Injectable()
export class UsersService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
    private readonly plans: PlanService,
  ) {}

  async list(q: ListQuery): Promise<Paginated<UserDto>> {
    const db = this.tenantDb.db();
    let base = db.selectFrom('users');
    if (q.search) {
      const term = `%${q.search}%`;
      base = base.where((eb) => eb.or([eb('fullName', 'ilike', term), eb('email', 'ilike', term)]));
    }
    const [{ total }, users] = await Promise.all([
      base.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow(),
      base
        .select(['id', 'email', 'fullName', 'locale', 'isActive', 'isOwner', 'lastLoginAt'])
        .orderBy('isOwner', 'desc')
        .orderBy('fullName')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
    ]);
    const assignments = await this.assignmentsFor(users.map((u) => u.id));
    return {
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
      items: users.map((u) => ({ ...u, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, assignments: assignments.get(u.id) ?? [] })),
    };
  }

  async get(id: string): Promise<UserDto> {
    const u = await this.tenantDb
      .db()
      .selectFrom('users')
      .select(['id', 'email', 'fullName', 'locale', 'isActive', 'isOwner', 'lastLoginAt'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!u) throw AppError.notFound('User');
    const assignments = await this.assignmentsFor([id]);
    return { ...u, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, assignments: assignments.get(id) ?? [] };
  }

  async create(input: CreateUserInput): Promise<UserDto> {
    await this.plans.assertCanAdd('users');
    const { tenantId, trx } = this.tenantDb.context();
    const { id } = await trx
      .insertInto('users')
      .values({ tenantId, email: input.email, fullName: input.fullName, locale: input.locale, passwordHash: await hashPassword(input.password) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.writeAssignments(id, input.assignments);
    const created = await this.get(id);
    await this.audit.record({ action: 'user.create', entityType: 'user', entityId: id, after: snapshot(created) });
    return created;
  }

  async update(id: string, input: UpdateUserInput): Promise<UserDto> {
    const before = await this.get(id);
    const { userId } = this.tenantDb.context();
    if (input.isActive === false && (before.isOwner || id === userId)) {
      throw AppError.forbidden(ERROR_CODES.PERMISSION_DENIED, 'The owner and your own account cannot be deactivated');
    }
    if (input.isActive === true && !before.isActive) await this.plans.assertCanAdd('users');

    await this.tenantDb.db().updateTable('users').set(input).where('id', '=', id).execute();
    if (input.isActive === false) {
      await this.tenantDb
        .db()
        .updateTable('refreshTokens')
        .set({ revokedAt: new Date() })
        .where('userId', '=', id)
        .where('revokedAt', 'is', null)
        .execute();
    }
    const after = await this.get(id);
    await this.audit.record({ action: 'user.update', entityType: 'user', entityId: id, before: snapshot(before), after: snapshot(after) });
    return after;
  }

  /** Replaces the user's role assignments (roles + location scopes) as a whole. */
  async setAssignments(id: string, assignments: RoleAssignmentInput[]): Promise<UserDto> {
    const before = await this.get(id);
    if (before.isOwner) throw AppError.forbidden(ERROR_CODES.SYSTEM_ROLE_PROTECTED, "The owner's Owner role cannot be changed");
    await this.tenantDb.db().deleteFrom('roleAssignments').where('userId', '=', id).execute();
    await this.writeAssignments(id, assignments);
    const after = await this.get(id);
    await this.audit.record({
      action: 'user.assignments.update',
      entityType: 'user',
      entityId: id,
      before: { assignments: before.assignments },
      after: { assignments: after.assignments },
    });
    return after;
  }

  private async writeAssignments(userId: string, assignments: RoleAssignmentInput[]): Promise<void> {
    if (!assignments.length) return;
    const { tenantId, trx } = this.tenantDb.context();
    const roleIds = [...new Set(assignments.map((a) => a.roleId))];
    if (roleIds.length !== assignments.length) throw AppError.conflict('Each role can be assigned only once; list all its locations together');

    const roles = await trx.selectFrom('roles').select(['id', 'isSystem']).where('id', 'in', roleIds).execute();
    if (roles.length !== roleIds.length) throw AppError.notFound('Role');
    // Privilege-escalation guard: only the owner can hand out the Owner role.
    if (roles.some((r) => r.isSystem) && !(await this.actorIsOwner())) {
      throw AppError.forbidden(ERROR_CODES.SYSTEM_ROLE_PROTECTED, 'Only the company owner can assign the Owner role');
    }

    for (const a of assignments) {
      const { id } = await trx
        .insertInto('roleAssignments')
        .values({ tenantId, userId, roleId: a.roleId, allLocations: a.allLocations })
        .returning('id')
        .executeTakeFirstOrThrow();
      const locationIds = a.allLocations ? [] : [...new Set(a.locationIds)];
      if (locationIds.length) {
        // Composite FK (tenant_id, location_id) rejects ids from other tenants.
        await trx
          .insertInto('roleAssignmentLocations')
          .values(locationIds.map((locationId) => ({ tenantId, assignmentId: id, locationId })))
          .execute();
      }
    }
  }

  private async actorIsOwner(): Promise<boolean> {
    const { userId, trx } = this.tenantDb.context();
    if (!userId) return false;
    const row = await trx.selectFrom('users').select('isOwner').where('id', '=', userId).executeTakeFirst();
    return row?.isOwner ?? false;
  }

  private async assignmentsFor(userIds: string[]): Promise<Map<string, UserDto['assignments']>> {
    const map = new Map<string, UserDto['assignments']>();
    if (!userIds.length) return map;
    const rows = await this.tenantDb
      .db()
      .selectFrom('roleAssignments as ra')
      .innerJoin('roles as r', 'r.id', 'ra.roleId')
      .select((eb) => [
        'ra.id',
        'ra.userId',
        'ra.roleId',
        'r.name as roleName',
        'ra.allLocations',
        eb
          .selectFrom('roleAssignmentLocations as ral')
          .whereRef('ral.assignmentId', '=', 'ra.id')
          .select(sql<string[]>`coalesce(array_agg(ral.location_id order by ral.location_id), '{}')`.as('ids'))
          .as('locationIds'),
      ])
      .where('ra.userId', 'in', userIds)
      .orderBy('r.name')
      .execute();
    for (const r of rows) {
      map.set(r.userId, [
        ...(map.get(r.userId) ?? []),
        { id: r.id, roleId: r.roleId, roleName: r.roleName, allLocations: r.allLocations, locationIds: r.locationIds ?? [] },
      ]);
    }
    return map;
  }
}

function snapshot(u: UserDto) {
  return { email: u.email, fullName: u.fullName, locale: u.locale, isActive: u.isActive };
}
