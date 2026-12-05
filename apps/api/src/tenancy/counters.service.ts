import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { TenantDb } from '../database/tenant-db.service';

/** Gap-free per-tenant sequences (barcodes now; document numbers later). */
@Injectable()
export class CountersService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** Reserves `count` consecutive values and returns the first. */
  async next(name: string, count = 1): Promise<bigint> {
    const { tenantId, trx } = this.tenantDb.context();
    const { rows } = await sql<{ value: string }>`
      insert into tenant_counters (tenant_id, name, value) values (${tenantId}, ${name}, ${count})
      on conflict (tenant_id, name) do update set value = tenant_counters.value + ${count}
      returning value`.execute(trx);
    return BigInt(rows[0]!.value) - BigInt(count) + 1n;
  }
}
