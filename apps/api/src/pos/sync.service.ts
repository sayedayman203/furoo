import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseError } from 'pg';
import { syncEventSchema, type SyncEvent, type SyncEventResult, type SyncRequest, type SyncResponse } from '@mbr/shared';
import { TenantDb } from '../database/tenant-db.service';
import { SettingsService } from '../settings/settings.service';
import { AlertsService } from './alerts.service';
import { DevicesService, type DeviceRow } from './devices.service';
import { EventOutcome } from './event-outcome';
import { SalesService, type RecordContext } from './sales.service';
import { ShiftsService } from './shifts.service';

/**
 * Offline sync ingestion (SRS 8.2-8.4).
 *
 * A till keeps an ordered outbox of events (shift opened, sale recorded,
 * shift closed) and sends them in batches whenever it is online. This service
 * applies a batch so that it is safe to send any number of times, in any
 * grouping:
 *
 *   - Idempotent: `sync_events` has one row per event id ever seen. A replayed
 *     event hits the primary key and is answered `duplicate` without effects.
 *     Documents also carry device-generated ids, as a second line of defence.
 *   - Ordered: events run in `seq` order. If one cannot run yet because a
 *     dependency has not arrived (e.g. a sale whose shift is in a later batch)
 *     it is answered `retry`, and so is everything after it in the batch, so
 *     a shift is never closed before all of its sales have been counted.
 *   - Isolated: each event runs inside its own SAVEPOINT. A rejected event
 *     rolls back cleanly, is stored with its payload (nothing a till sent is
 *     lost), and does not affect its neighbours.
 *
 * Processing is synchronous inside the request transaction: the till needs a
 * definite per-event answer to clear its queue, and Postgres constraints give
 * exactly-once semantics without an external queue (see README).
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly devices: DevicesService,
    private readonly settings: SettingsService,
    private readonly shifts: ShiftsService,
    private readonly sales: SalesService,
    private readonly alerts: AlertsService,
  ) {}

  async ingest(req: SyncRequest): Promise<SyncResponse> {
    const device = await this.devices.requireOperable(req.deviceId);
    const settings = await this.settings.get();
    const previousSyncAt = device.lastSyncAt;
    const now = new Date();

    if (previousSyncAt && now.getTime() - previousSyncAt.getTime() >= settings.offline.alertAfterHours * 3_600_000) {
      await this.alerts.raise({
        type: 'offline_threshold',
        locationId: device.locationId,
        deviceId: device.id,
        details: { lastSyncAt: previousSyncAt.toISOString(), hoursOffline: Math.round((now.getTime() - previousSyncAt.getTime()) / 360_000) / 10 },
      });
    }

    const parsed = req.events.map((raw) => ({ raw, result: syncEventSchema.safeParse(raw) }));
    const results: SyncEventResult[] = [];
    const valid: SyncEvent[] = [];
    for (const p of parsed) {
      if (p.result.success) valid.push(p.result.data);
      else {
        const id = typeof (p.raw as { id?: unknown })?.id === 'string' ? (p.raw as { id: string }).id : '';
        results.push({
          id,
          status: 'rejected',
          code: 'INVALID_EVENT',
          message: p.result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        });
      }
    }
    valid.sort((a, b) => a.seq - b.seq);

    const ctx: Omit<RecordContext, 'occurredAt'> = { device, previousSyncAt, settings };
    let blocked = false;
    let lastSeq = 0;
    let oldestRetry: string | null = null;
    let retries = 0;

    for (const ev of valid) {
      if (blocked) {
        results.push({ id: ev.id, status: 'retry', code: 'BLOCKED_BY_EARLIER', message: 'Waiting for an earlier event' });
        retries++;
        continue;
      }
      const outcome = await this.applyOne(ev, ctx);
      results.push({ id: ev.id, status: outcome.status, ...(outcome.code ? { code: outcome.code, message: outcome.message } : {}) });
      if (outcome.status === 'retry') {
        blocked = true;
        retries++;
        oldestRetry ??= ev.occurredAt;
      } else lastSeq = Math.max(lastSeq, ev.seq);
    }

    const pendingCount = (req.pending?.count ?? 0) + retries;
    const oldest = [req.pending?.oldestAt ?? null, oldestRetry].filter((x): x is string => !!x).sort()[0] ?? null;
    await this.devices.touchSync(device.id, { lastSeq, pendingCount, oldestPendingAt: oldest, appVersion: req.appVersion });

    return { serverTime: new Date().toISOString(), results, device: await this.devices.get(device.id) };
  }

  private async applyOne(ev: SyncEvent, ctx: Omit<RecordContext, 'occurredAt'>): Promise<EventOutcome> {
    const db = this.tenantDb.db();
    const { tenantId } = this.tenantDb.context();
    await sql`savepoint sync_event`.execute(db);

    const claimed = await db
      .insertInto('syncEvents')
      .values({ tenantId, eventId: ev.id, deviceId: ctx.device.id, seq: ev.seq, type: ev.type, status: 'applied', occurredAt: ev.occurredAt })
      .onConflict((oc) => oc.columns(['tenantId', 'eventId']).doNothing())
      .returning('eventId')
      .executeTakeFirst();
    if (!claimed) {
      await sql`release savepoint sync_event`.execute(db);
      return EventOutcome.duplicate();
    }

    let outcome: EventOutcome;
    try {
      outcome = await this.dispatch(ev, { ...ctx, occurredAt: ev.occurredAt });
    } catch (err) {
      // Constraint violations are data problems with this one event; anything
      // else is a bug and fails the whole batch so the till simply resends it.
      if (!(err instanceof DatabaseError)) throw err;
      this.logger.warn(`sync event ${ev.id} (${ev.type}) failed: ${err.message}`);
      outcome = EventOutcome.rejected(`DB_${err.code ?? 'ERROR'}`, 'The event conflicts with stored data', { constraint: err.constraint });
    }

    if (outcome.status === 'applied' || outcome.status === 'duplicate') {
      await sql`release savepoint sync_event`.execute(db);
      return outcome;
    }

    await sql`rollback to savepoint sync_event`.execute(db);
    await sql`release savepoint sync_event`.execute(db);
    if (outcome.status === 'rejected') {
      await db
        .insertInto('syncEvents')
        .values({
          tenantId,
          eventId: ev.id,
          deviceId: ctx.device.id,
          seq: ev.seq,
          type: ev.type,
          status: 'rejected',
          occurredAt: ev.occurredAt,
          error: JSON.stringify({ code: outcome.code, message: outcome.message, details: outcome.details ?? {} }),
          payload: JSON.stringify(ev.payload),
        })
        .execute();
    }
    return outcome;
  }

  private dispatch(ev: SyncEvent, ctx: RecordContext): Promise<EventOutcome> {
    const device: DeviceRow = ctx.device;
    switch (ev.type) {
      case 'shift.open':
        return this.shifts.applyOpen(device, ev.payload, ev.occurredAt);
      case 'shift.close':
        return this.shifts.applyClose(device, ev.payload, ev.occurredAt);
      case 'sale.record':
        return this.sales.record(ev.payload.sale, ctx);
    }
  }
}
