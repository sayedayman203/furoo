/**
 * Stock arithmetic shared by the API, the back office and the till
 * (SRS FR-INV-03, FR-TRF-03/04, FR-STK-02).
 */

/** FR-INV-03: what can be sold or promised = on hand minus held for reservations. */
export function availableQty(onHand: number, reserved: number): number {
  return onHand - reserved;
}

export interface CountVarianceLine {
  variantId: string;
  bookQty: number;
  countedQty: number;
  /** counted - book: > 0 surplus, < 0 shortage. */
  variance: number;
}

/**
 * FR-STK-02: variance per variant when a count is closed.
 *  - `counted`: what was scanned.
 *  - `book`: on-hand for the location at the moment of closing.
 *  - full counts treat every variant with book stock that was never scanned as counted 0;
 *    partial counts only judge what was scanned.
 */
export function countVariances(
  counted: ReadonlyMap<string, number>,
  book: ReadonlyMap<string, number>,
  scope: 'full' | 'partial',
): CountVarianceLine[] {
  const ids = new Set(counted.keys());
  if (scope === 'full') for (const [id, qty] of book) if (qty !== 0) ids.add(id);
  return [...ids]
    .map((variantId) => {
      const bookQty = book.get(variantId) ?? 0;
      const countedQty = counted.get(variantId) ?? 0;
      return { variantId, bookQty, countedQty, variance: countedQty - bookQty };
    })
    .sort((a, b) => a.variantId.localeCompare(b.variantId));
}

export function varianceSummary(lines: readonly CountVarianceLine[]): {
  surplus: number;
  shortage: number;
  absolute: number;
  linesWithVariance: number;
} {
  let surplus = 0;
  let shortage = 0;
  let linesWithVariance = 0;
  for (const l of lines) {
    if (l.variance > 0) surplus += l.variance;
    if (l.variance < 0) shortage += -l.variance;
    if (l.variance !== 0) linesWithVariance++;
  }
  return { surplus, shortage, absolute: surplus + shortage, linesWithVariance };
}

export interface TransferLineState {
  variantId: string;
  qtyRequested: number;
  qtyDispatched: number;
  qtyReceived: number;
}

/** Units dispatched but not (yet) received: on the road, owned by the transfer (FR-TRF-03). */
export function inTransitQty(l: TransferLineState): number {
  return Math.max(0, l.qtyDispatched - l.qtyReceived);
}

/**
 * FR-TRF-04: after a final receipt, every line where what arrived differs from
 * what was dispatched (short or over) is a discrepancy for the approver.
 */
export function transferDiscrepancies(
  lines: readonly TransferLineState[],
): { variantId: string; dispatched: number; received: number; difference: number }[] {
  return lines
    .filter((l) => l.qtyReceived !== l.qtyDispatched)
    .map((l) => ({ variantId: l.variantId, dispatched: l.qtyDispatched, received: l.qtyReceived, difference: l.qtyReceived - l.qtyDispatched }));
}

/** Whether every dispatched unit has arrived (a receipt may come in several goes). */
export function fullyReceived(lines: readonly TransferLineState[]): boolean {
  return lines.every((l) => l.qtyReceived >= l.qtyDispatched);
}
