/**
 * Offline thresholds (SRS FR-OFF-06/07). Both are tenant settings:
 *  - alert:  after `alertAfterHours` without a successful sync the till keeps
 *            selling but warns the cashier and shows up on the back office;
 *  - locked: after `lockAfterHours` the till stops taking NEW sales until it
 *            syncs successfully. Returns of queued work are never blocked.
 *
 * "Successful sync" = the server acknowledged a batch (an empty heartbeat
 * batch counts), so a till that is online but idle never locks.
 */
export type OfflineLevel = 'ok' | 'alert' | 'locked';

export interface OfflineStatus {
  level: OfflineLevel;
  hoursSinceSync: number;
  /** When the next level is reached, for the countdown in the POS banner. */
  alertAt: string;
  lockAt: string;
}

export function offlineStatus(
  lastSyncAt: string | Date | null,
  now: Date,
  thresholds: { alertAfterHours: number; lockAfterHours: number },
): OfflineStatus {
  // A till that has never synced was never registered online; treat as locked.
  const last = lastSyncAt ? new Date(lastSyncAt) : new Date(0);
  const hours = Math.max(0, (now.getTime() - last.getTime()) / 3_600_000);
  const level: OfflineLevel = hours >= thresholds.lockAfterHours ? 'locked' : hours >= thresholds.alertAfterHours ? 'alert' : 'ok';
  return {
    level,
    hoursSinceSync: Math.round(hours * 10) / 10,
    alertAt: new Date(last.getTime() + thresholds.alertAfterHours * 3_600_000).toISOString(),
    lockAt: new Date(last.getTime() + thresholds.lockAfterHours * 3_600_000).toISOString(),
  };
}
