import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES, tenantSettingsSchema, type TenantSettings } from '@mbr/shared';
import { AppError } from '../common/app-error';
import { TenantDb } from '../database/tenant-db.service';
import { AuditService } from '../audit/audit.service';

/** Tenant settings (SRS 2.5): JSONB validated by the shared schema on read and write. */
@Injectable()
export class SettingsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<TenantSettings> {
    const row = await this.tenantDb.db().selectFrom('tenantSettings').select('settings').executeTakeFirst();
    // Parsing fills defaults for keys added after the row was written.
    return tenantSettingsSchema.parse(row?.settings ?? {});
  }

  async patch(patch: Record<string, unknown>): Promise<TenantSettings> {
    const before = await this.get();
    const parsed = tenantSettingsSchema.safeParse(deepMerge(before, patch));
    if (!parsed.success) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_FAILED,
        'Invalid settings',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    const { tenantId, trx } = this.tenantDb.context();
    await trx
      .insertInto('tenantSettings')
      .values({ tenantId, settings: JSON.stringify(parsed.data) })
      .onConflict((oc) => oc.column('tenantId').doUpdateSet({ settings: JSON.stringify(parsed.data) }))
      .execute();
    await this.audit.record({ action: 'settings.update', entityType: 'settings', entityId: tenantId, before, after: parsed.data });
    return parsed.data;
  }
}

/** Objects merge recursively; arrays and scalars replace. */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
