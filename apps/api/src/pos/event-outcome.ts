import type { SyncEventStatus } from '@mbr/shared';

/** Result of applying one sync event; mapped 1:1 onto the per-event sync response. */
export class EventOutcome {
  private constructor(
    readonly status: SyncEventStatus,
    readonly code?: string,
    readonly message?: string,
    /** Stored with a rejection so dependent events can be resolved later. */
    readonly details?: Record<string, unknown>,
  ) {}

  static applied(): EventOutcome {
    return new EventOutcome('applied');
  }

  static duplicate(): EventOutcome {
    return new EventOutcome('duplicate');
  }

  /** A dependency (e.g. the shift) has not arrived yet; the till keeps the event and resends it. */
  static retry(code: string, message: string): EventOutcome {
    return new EventOutcome('retry', code, message);
  }

  /** Malformed or impossible; recorded and dropped from the till's queue. */
  static rejected(code: string, message: string, details?: Record<string, unknown>): EventOutcome {
    return new EventOutcome('rejected', code, message, details);
  }
}
