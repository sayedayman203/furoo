import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@mbr/shared';

export const REQUIRED_PERMISSION = 'mbr:requiredPermission';

export interface PermissionRequirement {
  permission: PermissionCode;
  /**
   * For location-scoped permissions acting on one location: the route param that
   * holds the location id. Without it, holding the permission at any location is
   * enough and the service narrows results with `AccessGrants.locationsFor`.
   */
  locationParam?: string;
}

/** Declares the permission a route needs. Routes without it only need a login. */
export const RequirePermission = (permission: PermissionCode, opts: { locationParam?: string } = {}) =>
  SetMetadata(REQUIRED_PERMISSION, { permission, ...opts } satisfies PermissionRequirement);
