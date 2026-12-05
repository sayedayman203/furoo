import { Injectable } from '@nestjs/common';
import { ERROR_CODES, type PermissionCode } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AccessGrants } from './access-grants';

@Injectable()
export class AccessService {
  constructor(private readonly tenantDb: TenantDb) {}

  /**
   * Loads the user's grants inside the current tenant transaction. Read fresh on
   * every request, so permission changes apply immediately (FR-RBAC-01).
   */
  async load(userId: string): Promise<AccessGrants> {
    const rows = await this.tenantDb
      .db()
      .selectFrom('roleAssignments as ra')
      .innerJoin('users as u', (j) => j.onRef('u.id', '=', 'ra.userId').on('u.isActive', '=', true))
      .innerJoin('rolePermissions as rp', 'rp.roleId', 'ra.roleId')
      .leftJoin('roleAssignmentLocations as ral', 'ral.assignmentId', 'ra.id')
      .select(['rp.permissionCode', 'ra.allLocations', 'ral.locationId'])
      .where('ra.userId', '=', userId)
      .execute();
    return AccessGrants.fromRows(rows);
  }

  /** Grants of the user making the current request. */
  current(): AccessGrants {
    return this.tenantDb.context().grants ?? AccessGrants.none();
  }

  /**
   * For location-scoped actions whose location is not a route param (it comes
   * from the body, or from a record such as a till): throws OUT_OF_SCOPE unless
   * one of `permissions` applies at `locationId`.
   */
  assertAt(locationId: string, ...permissions: PermissionCode[]): void {
    const grants = this.current();
    if (permissions.some((p) => grants.canAt(p, locationId))) return;
    const held = permissions.some((p) => grants.has(p));
    throw AppError.forbidden(
      held ? ERROR_CODES.OUT_OF_SCOPE : ERROR_CODES.PERMISSION_DENIED,
      `Requires ${permissions.join(' or ')} at this location`,
      { permissions, locationId },
    );
  }
}
