import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { MovementReason } from '@mbr/shared';
import { TenantDb } from '../database/tenant-db.service';

export interface StockChange {
  locationId: string;
  variantId: string;
  /** + into the bucket, - out of it. */
  qty: number;
  reason: MovementReason;
  /** `on_hand` (physical stock, default) or `reserved` (held for a customer reservation). */
  bucket?: 'on_hand' | 'reserved';
  refType?: string;
  refId?: string;
}

export interface StockLevel {
  onHand: number;
  reserved: number;
}

/**
 * The stock ledger (SRS FR-INV-02). Every change is an append-only movement
 * row plus an atomic upsert of the running level, in the same transaction, so
 * `stock_levels` always equals the sum of `stock_movements` per bucket.
 *
 * on_hand may go negative on purpose: a sale that already happened offline is
 * recorded and the caller raises an alert. `reserved` can never go below zero
 * (check constraint). Callers that must NOT oversell (dispatching a transfer,
 * holding a reservation) lock the level first with `lock()`.
 */
@Injectable()
export class StockService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** Applies the change and returns the new on-hand quantity (M2 signature). */
  async apply(c: StockChange): Promise<number> {
    return (await this.applyChange(c)).onHand;
  }

  /** Applies the change and returns both running totals. */
  async applyChange(c: StockChange): Promise<StockLevel> {
    const { tenantId, userId, trx } = this.tenantDb.context();
    const bucket = c.bucket ?? 'on_hand';
    await trx
      .insertInto('stockMovements')
      .values({
        tenantId,
        locationId: c.locationId,
        variantId: c.variantId,
        qty: c.qty,
        reason: c.reason,
        bucket,
        refType: c.refType ?? null,
        refId: c.refId ?? null,
        userId: userId || null,
      })
      .execute();
    const onHand = bucket === 'on_hand' ? c.qty : 0;
    const reserved = bucket === 'reserved' ? c.qty : 0;
    // CHECK constraints are evaluated on the proposed INSERT row even when it
    // ends up as an UPDATE, so the inserted reserved value is clamped at 0.
    const { rows } = await sql<StockLevel>`
      insert into stock_levels (tenant_id, location_id, variant_id, on_hand, reserved)
      values (${tenantId}, ${c.locationId}, ${c.variantId}, ${onHand}, ${Math.max(reserved, 0)})
      on conflict (tenant_id, location_id, variant_id) do update
        set on_hand = stock_levels.on_hand + ${onHand}::int,
            reserved = stock_levels.reserved + ${reserved}::int
      returning on_hand as "onHand", reserved`.execute(trx);
    return rows[0]!;
  }

  /**
   * Locks and returns the levels of `variantIds` at `locationId` (missing rows
   * read as 0). Rows are locked in id order so concurrent dispatches cannot deadlock.
   */
  async lock(locationId: string, variantIds: string[]): Promise<Map<string, StockLevel>> {
    const out = new Map<string, StockLevel>();
    if (!variantIds.length) return out;
    const ids = [...new Set(variantIds)].sort();
    const rows = await this.tenantDb
      .db()
      .selectFrom('stockLevels')
      .select(['variantId', 'onHand', 'reserved'])
      .where('locationId', '=', locationId)
      .where('variantId', 'in', ids)
      .orderBy('variantId')
      .forUpdate()
      .execute();
    for (const id of ids) out.set(id, { onHand: 0, reserved: 0 });
    for (const r of rows) out.set(r.variantId, { onHand: r.onHand, reserved: r.reserved });
    return out;
  }
}
