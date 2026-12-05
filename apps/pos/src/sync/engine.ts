import type { SyncEventStatus, SyncRequest, SyncResponse } from '@mbr/shared';

/**
 * The till's outbox (SRS 8.2). Everything the cashier does that the server
 * must know - shift opened, sale/return/exchange recorded, shift closed - is
 * written to IndexedDB FIRST, in the same local step that updates the screen,
 * and pushed to the server later in order.
 *
 * Guarantees, together with the server's ledger:
 *  - nothing is lost: an event leaves the outbox only when the server answered
 *    applied / duplicate / rejected for it (rejected ones are kept aside for
 *    the manager, never silently dropped);
 *  - nothing is applied twice: event and document ids are generated here, and
 *    the server stores each id once, so a resend after a timeout is harmless;
 *  - order is kept: events carry a strictly increasing `seq`; the server
 *    applies a batch in seq order and answers `retry` for everything after an
 *    event whose dependency has not arrived yet.
 *
 * Storage and transport are injected so the engine is unit-tested in Node.
 */

export type OutboxType = 'shift.open' | 'shift.close' | 'sale.record';

export interface OutboxEvent {
  id: string;
  seq: number;
  type: OutboxType;
  occurredAt: string;
  payload: unknown;
  attempts: number;
  lastError?: string;
}

export interface RejectedEvent extends OutboxEvent {
  code: string;
  message: string;
  rejectedAt: string;
}

export interface SyncStore {
  /** Atomically reserves the next event sequence number. */
  nextSeq(): Promise<number>;
  add(ev: OutboxEvent): Promise<void>;
  /** Oldest first, by seq. */
  peek(limit: number): Promise<OutboxEvent[]>;
  count(): Promise<number>;
  remove(ids: string[]): Promise<void>;
  update(events: OutboxEvent[]): Promise<void>;
  reject(events: RejectedEvent[]): Promise<void>;
  getLastSyncAt(): Promise<string | null>;
  setLastSyncAt(iso: string): Promise<void>;
}

export interface SyncTransport {
  push(req: SyncRequest): Promise<SyncResponse>;
}

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncState {
  phase: SyncPhase;
  pending: number;
  rejected: number;
  lastSyncAt: string | null;
  lastError: string | null;
  /** Server view of this till after the last successful round. */
  device: SyncResponse['device'] | null;
}

export interface SyncEngineOptions {
  deviceId: string;
  appVersion: string;
  batchSize?: number;
  /** Clock and id factory are injectable for tests. */
  now?: () => Date;
  uuid?: () => string;
  /** Distinguishes "no network" from a server error (e.g. fetch TypeError). */
  isNetworkError?: (err: unknown) => boolean;
}

const DONE: SyncEventStatus[] = ['applied', 'duplicate'];

export class SyncEngine {
  private readonly batchSize: number;
  private readonly now: () => Date;
  private readonly uuid: () => string;
  private readonly isNetworkError: (err: unknown) => boolean;
  private running: Promise<SyncState> | null = null;
  private listeners = new Set<(s: SyncState) => void>();
  private state: SyncState = { phase: 'idle', pending: 0, rejected: 0, lastSyncAt: null, lastError: null, device: null };

  constructor(
    private readonly store: SyncStore,
    private readonly transport: SyncTransport,
    private readonly opts: SyncEngineOptions,
  ) {
    this.batchSize = opts.batchSize ?? 50;
    this.now = opts.now ?? (() => new Date());
    this.uuid = opts.uuid ?? (() => crypto.randomUUID());
    this.isNetworkError = opts.isNetworkError ?? ((e) => e instanceof TypeError);
  }

  get snapshot(): SyncState {
    return this.state;
  }

  subscribe(fn: (s: SyncState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  async init(): Promise<void> {
    this.set({ pending: await this.store.count(), lastSyncAt: await this.store.getLastSyncAt() });
  }

  /** Records an event locally. Never touches the network; call flush() after. */
  async enqueue(type: OutboxType, payload: unknown, occurredAt = this.now()): Promise<OutboxEvent> {
    const ev: OutboxEvent = { id: this.uuid(), seq: await this.store.nextSeq(), type, occurredAt: occurredAt.toISOString(), payload, attempts: 0 };
    await this.store.add(ev);
    this.set({ pending: this.state.pending + 1 });
    return ev;
  }

  /**
   * Pushes the outbox in batches until it is empty or the server asks to retry.
   * With nothing queued it still sends one empty batch: a heartbeat that keeps
   * an idle but online till from reaching the offline lock.
   * Concurrent calls share one run.
   */
  flush(): Promise<SyncState> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<SyncState> {
    this.set({ phase: 'syncing', lastError: null });
    let first = true;
    try {
      for (;;) {
        const batch = await this.store.peek(this.batchSize);
        if (!batch.length && !first) break;
        first = false;

        const remaining = (await this.store.count()) - batch.length;
        const oldestRemaining = remaining > 0 ? await this.oldestAfter(batch) : null;
        const res = await this.transport.push({
          deviceId: this.opts.deviceId,
          appVersion: this.opts.appVersion,
          pending: { count: remaining, oldestAt: oldestRemaining },
          events: batch.map(({ id, seq, type, occurredAt, payload }) => ({ id, seq, type, occurredAt, payload })),
        });
        await this.store.setLastSyncAt(res.serverTime);

        const byId = new Map(res.results.map((r) => [r.id, r]));
        const done: string[] = [];
        const rejected: RejectedEvent[] = [];
        const retried: OutboxEvent[] = [];
        for (const ev of batch) {
          const r = byId.get(ev.id);
          if (r && DONE.includes(r.status)) done.push(ev.id);
          else if (r?.status === 'rejected')
            rejected.push({ ...ev, code: r.code ?? 'REJECTED', message: r.message ?? '', rejectedAt: res.serverTime });
          else retried.push({ ...ev, attempts: ev.attempts + 1, lastError: r?.code ?? 'NO_RESULT' });
        }
        if (rejected.length) await this.store.reject(rejected);
        await this.store.remove([...done, ...rejected.map((e) => e.id)]);
        if (retried.length) await this.store.update(retried);

        this.set({
          pending: await this.store.count(),
          rejected: this.state.rejected + rejected.length,
          lastSyncAt: res.serverTime,
          device: res.device,
        });
        // Something has to arrive first (or be fixed); try again on the next tick.
        if (retried.length || batch.length < this.batchSize) break;
      }
      this.set({ phase: 'idle' });
    } catch (err) {
      const offline = this.isNetworkError(err);
      this.set({ phase: offline ? 'offline' : 'error', lastError: err instanceof Error ? err.message : String(err) });
    }
    return this.state;
  }

  private async oldestAfter(batch: OutboxEvent[]): Promise<string | null> {
    // The outbox is seq-ordered, so the first event after this batch is the oldest left.
    const next = await this.store.peek(batch.length + 1);
    return next[batch.length]?.occurredAt ?? null;
  }

  private set(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }
}
