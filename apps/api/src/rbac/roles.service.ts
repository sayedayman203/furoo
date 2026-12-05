import { Injectable } from '@nestjs/common';
import { ERROR_CODES, PERMISSION_CODES, type CreateRoleInput, type RoleDto, type UpdateRoleInput } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class RolesService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const db = this.tenantDb.db();
    const roles = await db
      .selectFrom('roles as r')
      .select((eb) => [
        'r.id',
        'r.name',
        'r.description',
        'r.isSystem',
        eb
          .selectFrom('roleAssignments as ra')
          .whereRef('ra.roleId', '=', 'r.id')
          .select((e) => e.fn.countAll<string>().as('n'))
          .as('userCount'),
      ])
      .orderBy('r.isSystem', 'desc')
      .orderBy('r.name')
      .execute();
    const perms = await db.selectFrom('rolePermissions').select(['roleId', 'permissionCode']).execute();
    const byRole = new Map<string, string[]>();
    for (const p of perms) byRole.set(p.roleId, [...(byRole.get(p.roleId) ?? []), p.permissionCode]);
    return roles.map((r) => ({ ...r, userCount: Number(r.userCount ?? 0), permissions: (byRole.get(r.id) ?? []).sort() }));
  }

  async get(id: string): Promise<RoleDto> {
    const role = (await this.list()).find((r) => r.id === id);
    if (!role) throw AppError.notFound('Role');
    return role;
  }

  async create(input: CreateRoleInput): Promise<RoleDto> {
    const { tenantId, trx } = this.tenantDb.context();
    const { id } = await trx
      .insertInto('roles')
      .values({ tenantId, name: input.name, description: input.description ?? null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.replacePermissions(id, input.permissions);
    const created = await this.get(id);
    await this.audit.record({ action: 'role.create', entityType: 'role', entityId: id, after: snapshot(created) });
    return created;
  }

  async update(id: string, input: UpdateRoleInput): Promise<RoleDto> {
    const before = await this.get(id);
    if (before.isSystem) throw this.systemRoleError();
    const db = this.tenantDb.db();

    if (input.name !== undefined || input.description !== undefined) {
      await db
        .updateTable('roles')
        .set({ ...(input.name !== undefined && { name: input.name }), ...(input.description !== undefined && { description: input.description }) })
        .where('id', '=', id)
        .execute();
    }
    if (input.permissions) await this.replacePermissions(id, input.permissions);

    const after = await this.get(id);
    await this.audit.record({ action: 'role.update', entityType: 'role', entityId: id, before: snapshot(before), after: snapshot(after) });
    return after;
  }

  /** FR-RBAC-01: copy a role as a starting point for a new one. */
  async copy(id: string, name: string): Promise<RoleDto> {
    const source = await this.get(id);
    const permissions = source.isSystem ? [...PERMISSION_CODES] : (source.permissions as CreateRoleInput['permissions']);
    const created = await this.create({ name, description: source.description ?? undefined, permissions });
    await this.audit.record({ action: 'role.copy', entityType: 'role', entityId: created.id, before: { sourceRoleId: id } });
    return created;
  }

  async remove(id: string): Promise<void> {
    const role = await this.get(id);
    if (role.isSystem) throw this.systemRoleError();
    if (role.userCount > 0) {
      throw AppError.conflict(`Role is assigned to ${role.userCount} user(s); remove the assignments first`, { userCount: role.userCount });
    }
    await this.tenantDb.db().deleteFrom('roles').where('id', '=', id).execute();
    await this.audit.record({ action: 'role.delete', entityType: 'role', entityId: id, before: snapshot(role) });
  }

  private async replacePermissions(roleId: string, permissions: readonly string[]): Promise<void> {
    const { tenantId, trx } = this.tenantDb.context();
    await trx.deleteFrom('rolePermissions').where('roleId', '=', roleId).execute();
    const unique = [...new Set(permissions)];
    if (unique.length) {
      await trx
        .insertInto('rolePermissions')
        .values(unique.map((permissionCode) => ({ tenantId, roleId, permissionCode })))
        .execute();
    }
  }

  private systemRoleError(): AppError {
    return AppError.forbidden(ERROR_CODES.SYSTEM_ROLE_PROTECTED, 'The Owner role cannot be changed or deleted');
  }
}

function snapshot(r: RoleDto) {
  return { name: r.name, description: r.description, permissions: r.permissions };
}
