import { getPermission, type PermissionCode, type SessionGrant } from '@mbr/shared';

type Coverage = 'all' | Set<string>;

/**
 * The effective permissions of one user for one request: the union of all their
 * role assignments (FR-RBAC-03), each limited to the assignment's scope (FR-RBAC-04).
 */
export class AccessGrants {
  private constructor(private readonly coverage: ReadonlyMap<string, Coverage>) {}

  static fromRows(rows: { permissionCode: string; allLocations: boolean; locationId: string | null }[]): AccessGrants {
    const map = new Map<string, Coverage>();
    for (const row of rows) {
      const current = map.get(row.permissionCode);
      if (current === 'all') continue;
      if (row.allLocations) {
        map.set(row.permissionCode, 'all');
        continue;
      }
      const set = current ?? new Set<string>();
      if (row.locationId) set.add(row.locationId);
      map.set(row.permissionCode, set);
    }
    return new AccessGrants(map);
  }

  static none(): AccessGrants {
    return new AccessGrants(new Map());
  }

  /**
   * Tenant-scoped permissions: held through any assignment.
   * Location-scoped permissions: held at one or more locations.
   */
  has(permission: PermissionCode): boolean {
    const c = this.coverage.get(permission);
    return c === 'all' || (c !== undefined && c.size > 0);
  }

  /** Whether `permission` applies at `locationId`. */
  canAt(permission: PermissionCode, locationId: string): boolean {
    const c = this.coverage.get(permission);
    return c === 'all' || (c !== undefined && c.has(locationId));
  }

  /** Locations where `permission` applies, for filtering lists. */
  locationsFor(permission: PermissionCode): 'all' | string[] {
    const c = this.coverage.get(permission);
    if (c === 'all') return 'all';
    return c ? [...c] : [];
  }

  toSessionGrants(): SessionGrant[] {
    return [...this.coverage.entries()]
      .filter(([code]) => getPermission(code) !== undefined)
      .map(([permission, c]) => ({ permission, locations: c === 'all' ? 'all' : [...c] }));
  }
}
