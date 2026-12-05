import { randomUUID } from 'node:crypto';
import type { PosDeviceDto, SyncRequest, SyncResponse } from '@mbr/shared';
import { SyncEngine, type OutboxEvent, type RejectedEvent, type SyncStore, type SyncTransport } from './engine';

class MemoryStore implements SyncStore {
  seq = 0;
  events: OutboxEvent[] = [];
  rejected: RejectedEvent[] = [];
  lastSyncAt: string | null = null;
  async nextSeq() {
    return ++this.seq;
  }
  async add(ev: OutboxEvent) {
    this.events.push(ev);
  }
  async peek(limit: number) {
    return [...this.events].sort((a, b) => a.seq - b.seq).slice(0, limit);
  }
  async count() {
    return this.events.length;
  }
  async remove(ids: string[]) {
    this.events = this.events.filter((e) => !ids.includes(e.id));
  }
  async update(evs: OutboxEvent[]) {
    for (const ev of evs) this.events = this.events.map((e) => (e.id === ev.id ? ev : e));
  }
  async reject(evs: RejectedEvent[]) {
    this.rejected.push(...evs);
  }
  async getLastSyncAt() {
    return this.lastSyncAt;
  }
  async setLastSyncAt(iso: string) {
    this.lastSyncAt = iso;
  }
}

/** Mimics the server's rules: ledger by event id, shifts must exist before their sales. */
class FakeServer implements SyncTransport {
  seen = new Set<string>();
  shifts = new Set<string>();
  sales = new Set<string>();
  requests: SyncRequest[] = [];
  down = false;
  /** Drop the response after applying (simulates a timeout on the way back). */
  loseNextResponse = false;

  async push(req: SyncRequest): Promise<SyncResponse> {
    if (this.down) throw new TypeError('Failed to fetch');
    this.requests.push(req);
    const events = (req.events as { id: string; seq: number; type: string; payload: Record<string, unknown> }[])
      .slice()
      .sort((a, b) => a.seq - b.seq);
    let blocked = false;
    const results: SyncResponse['results'] = events.map((ev) => {
      if (blocked) return { id: ev.id, status: 'retry' as const };
      if (this.seen.has(ev.id)) return { id: ev.id, status: 'duplicate' as const };
      if (ev.type === 'bad') {
        this.seen.add(ev.id);
        return { id: ev.id, status: 'rejected' as const, code: 'INVALID_EVENT', message: 'bad' };
      }
      if (ev.type === 'shift.open') this.shifts.add(ev.payload.shiftId as string);
      if (ev.type === 'sale.record') {
        if (!this.shifts.has(ev.payload.shiftId as string)) {
          blocked = true;
          return { id: ev.id, status: 'retry' as const, code: 'SHIFT_NOT_SYNCED' };
        }
        this.sales.add(ev.payload.saleId as string);
      }
      this.seen.add(ev.id);
      return { id: ev.id, status: 'applied' as const };
    });
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new TypeError('network timeout');
    }
    return { serverTime: new Date().toISOString(), results, device: { id: req.deviceId } as PosDeviceDto };
  }
}

function setup(batchSize = 50) {
  const store = new MemoryStore();
  const server = new FakeServer();
  const engine = new SyncEngine(store, server, { deviceId: randomUUID(), appVersion: 'test', batchSize, uuid: randomUUID });
  return { store, server, engine };
}

describe('SyncEngine', () => {
  it('keeps working offline: events queue locally and go out in order once online', async () => {
    const { store, server, engine } = setup();
    server.down = true;
    const shiftId = randomUUID();
    await engine.enqueue('shift.open', { shiftId });
    await engine.enqueue('sale.record', { shiftId, saleId: 's1' });
    await engine.enqueue('sale.record', { shiftId, saleId: 's2' });
    expect((await engine.flush()).phase).toBe('offline');
    expect(await store.count()).toBe(3);

    server.down = false;
    const state = await engine.flush();
    expect(state).toMatchObject({ phase: 'idle', pending: 0 });
    expect(server.requests[0]!.events.map((e) => (e as OutboxEvent).seq)).toEqual([1, 2, 3]);
    expect([...server.sales]).toEqual(['s1', 's2']);
    expect(store.lastSyncAt).not.toBeNull();
  });

  it('a lost response is harmless: the resend is answered "duplicate" and the queue clears', async () => {
    const { store, server, engine } = setup();
    const shiftId = randomUUID();
    await engine.enqueue('shift.open', { shiftId });
    await engine.enqueue('sale.record', { shiftId, saleId: 's1' });
    server.loseNextResponse = true;
    expect((await engine.flush()).phase).toBe('offline');
    expect(await store.count()).toBe(2); // applied on the server, but we never heard back

    await engine.flush();
    expect(await store.count()).toBe(0);
    expect(server.sales.size).toBe(1);
  });

  it('keeps "retry" events (and everything after them) for the next round', async () => {
    const { store, server, engine } = setup();
    const shiftId = randomUUID();
    // Simulate a sale whose shift-open event was queued on another, still offline, path.
    await engine.enqueue('sale.record', { shiftId, saleId: 's1' });
    await engine.enqueue('sale.record', { shiftId, saleId: 's2' });
    await engine.flush();
    expect(await store.count()).toBe(2);
    expect(store.events.every((e) => e.attempts === 1)).toBe(true);
    expect(server.requests[0]!.pending).toEqual({ count: 0, oldestAt: null });

    server.shifts.add(shiftId);
    await engine.flush();
    expect(await store.count()).toBe(0);
  });

  it('sets rejected events aside instead of losing or resending them forever', async () => {
    const { store, engine } = setup();
    await engine.enqueue('bad' as never, {});
    const state = await engine.flush();
    expect(state.rejected).toBe(1);
    expect(store.rejected[0]).toMatchObject({ code: 'INVALID_EVENT' });
    expect(await store.count()).toBe(0);
  });

  it('sends in batches and reports what is still queued', async () => {
    const { server, engine } = setup(2);
    const shiftId = randomUUID();
    await engine.enqueue('shift.open', { shiftId });
    for (let i = 0; i < 4; i++) await engine.enqueue('sale.record', { shiftId, saleId: `s${i}` });
    await engine.flush();
    expect(server.requests.map((r) => r.events.length)).toEqual([2, 2, 1]);
    expect(server.requests[0]!.pending!.count).toBe(3);
    expect(server.sales.size).toBe(4);
  });

  it('sends an empty heartbeat when idle, which refreshes the last successful sync', async () => {
    const { store, server, engine } = setup();
    await engine.flush();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.events).toEqual([]);
    expect(store.lastSyncAt).not.toBeNull();
  });

  it('concurrent flushes share one network round', async () => {
    const { server, engine } = setup();
    await Promise.all([engine.flush(), engine.flush(), engine.flush()]);
    expect(server.requests).toHaveLength(1);
  });
});
