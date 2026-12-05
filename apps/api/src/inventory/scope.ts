import type { PermissionCode } from '@mbr/shared';
import type { AccessService } from '../rbac/access.service';

/** Union of the locations where any of `perms` applies ('all' wins). */
export function scopeOf(access: AccessService, perms: PermissionCode[]): 'all' | string[] {
  const grants = access.current();
  const set = new Set<string>();
  for (const p of perms) {
    const s = grants.locationsFor(p);
    if (s === 'all') return 'all';
    s.forEach((x) => set.add(x));
  }
  return [...set];
}

export function canAny(access: AccessService, perms: PermissionCode[], locationId: string): boolean {
  const grants = access.current();
  return perms.some((p) => grants.canAt(p, locationId));
}

/** Who may SEE stock documents of a location. */
export const STOCK_VIEW_PERMS: PermissionCode[] = [
  'inventory.view',
  'transfers.request',
  'transfers.approve',
  'transfers.dispatch',
  'purchases.manage',
  'stock_counts.run',
  'stock_counts.approve',
];
