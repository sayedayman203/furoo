import { DEFAULT_TENANT_SETTINGS, tenantSettingsSchema } from '@mbr/shared';
import { deepMerge } from './settings.service';

describe('tenant settings', () => {
  it('defaults the offline alert to 24 hours with a separate, later lock (FR-OFF-06/07)', () => {
    expect(DEFAULT_TENANT_SETTINGS.offline).toEqual({ alertAfterHours: 24, lockAfterHours: 72 });
  });

  it('deep-merges a partial patch and keeps sibling values', () => {
    const merged = deepMerge(DEFAULT_TENANT_SETTINGS, { offline: { lockAfterHours: 48 } });
    expect(tenantSettingsSchema.parse(merged).offline).toEqual({ alertAfterHours: 24, lockAfterHours: 48 });
  });

  it('rejects a lock threshold that is not after the alert threshold', () => {
    const merged = deepMerge(DEFAULT_TENANT_SETTINGS, { offline: { alertAfterHours: 48, lockAfterHours: 24 } });
    expect(tenantSettingsSchema.safeParse(merged).success).toBe(false);
  });

  it('rejects unknown keys so typos do not silently pass', () => {
    expect(tenantSettingsSchema.safeParse({ offlineHours: 5 }).success).toBe(false);
  });
});
