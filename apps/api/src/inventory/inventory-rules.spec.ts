import {
  applicableStages,
  buildTspl,
  countVariances,
  ean13Modules,
  fullyReceived,
  inTransitQty,
  nextApprovalState,
  transferDiscrepancies,
  validateWorkflow,
  varianceSummary,
  type WorkflowStageDef,
} from '@mbr/shared';

const stage = (p: Partial<WorkflowStageDef>): WorkflowStageDef => ({
  nameEn: 's',
  nameAr: 's',
  permission: 'transfers.approve',
  roleId: null,
  side: 'destination',
  minQty: null,
  minValue: null,
  valueCurrency: null,
  ...p,
});

describe('workflow rules', () => {
  const chain = [
    stage({ nameEn: 'always' }),
    stage({ nameEn: 'big', minQty: 20 }),
    stage({ nameEn: 'valuable', minValue: 10_000, valueCurrency: 'EGP' }),
  ];

  it('applies a stage only when every threshold it sets is met', () => {
    expect(applicableStages(chain, { qty: 5, valueByCurrency: { EGP: 2_000 } }).map((s) => s.nameEn)).toEqual(['always']);
    expect(applicableStages(chain, { qty: 25, valueByCurrency: { EGP: 2_000 } }).map((s) => s.nameEn)).toEqual(['always', 'big']);
    expect(applicableStages(chain, { qty: 25, valueByCurrency: { EGP: 12_000 } }).map((s) => s.nameEn)).toEqual(['always', 'big', 'valuable']);
    // A value threshold in EGP is not met by SAR value: currencies are never converted.
    expect(applicableStages(chain, { qty: 1, valueByCurrency: { SAR: 50_000 } }).map((s) => s.nameEn)).toEqual(['always']);
    expect(applicableStages([stage({ minQty: 3 })], { qty: 1, valueByCurrency: {} })).toEqual([]);
  });

  it('moves through stages; reject and return end the round', () => {
    expect(nextApprovalState({ stageNo: 1, stageCount: 2 }, 'approve')).toEqual({ status: 'pending', stageNo: 2 });
    expect(nextApprovalState({ stageNo: 2, stageCount: 2 }, 'approve')).toEqual({ status: 'approved', stageNo: 2 });
    expect(nextApprovalState({ stageNo: 1, stageCount: 2 }, 'reject')).toEqual({ status: 'rejected', stageNo: 1 });
    expect(nextApprovalState({ stageNo: 2, stageCount: 3 }, 'return')).toEqual({ status: 'returned', stageNo: 2 });
  });

  it('validates which permissions and sides make sense per process', () => {
    expect(validateWorkflow('transfer', [stage({})])).toEqual([]);
    expect(validateWorkflow('stock_count', [stage({})])).toHaveLength(2);
    expect(validateWorkflow('stock_count', [stage({ permission: 'stock_counts.approve', side: 'location' })])).toEqual([]);
  });
});

describe('stock maths', () => {
  it('partial counts judge only what was scanned; full counts zero the rest', () => {
    const counted = new Map([['a', 3]]);
    const book = new Map([
      ['a', 4],
      ['b', 2],
      ['c', 0],
    ]);
    expect(countVariances(counted, book, 'partial')).toEqual([{ variantId: 'a', bookQty: 4, countedQty: 3, variance: -1 }]);
    const full = countVariances(counted, book, 'full');
    expect(full.map((l) => [l.variantId, l.variance])).toEqual([
      ['a', -1],
      ['b', -2],
    ]);
    expect(varianceSummary([...full, { variantId: 'd', bookQty: 0, countedQty: 5, variance: 5 }])).toEqual({
      surplus: 5,
      shortage: 3,
      absolute: 8,
      linesWithVariance: 3,
    });
  });

  it('in transit = dispatched - received; discrepancies compare arrival with dispatch', () => {
    const lines = [
      { variantId: 'a', qtyRequested: 5, qtyDispatched: 5, qtyReceived: 4 },
      { variantId: 'b', qtyRequested: 4, qtyDispatched: 3, qtyReceived: 3 },
    ];
    expect(lines.map(inTransitQty)).toEqual([1, 0]);
    expect(fullyReceived(lines)).toBe(false);
    expect(transferDiscrepancies(lines)).toEqual([{ variantId: 'a', dispatched: 5, received: 4, difference: -1 }]);
  });
});

describe('labels', () => {
  it('encodes EAN-13 bars (95 modules, guard patterns) and rejects bad check digits', () => {
    const m = ean13Modules('4006381333931');
    expect(m).toHaveLength(95);
    expect(m.startsWith('101')).toBe(true);
    expect(m.slice(45, 50)).toBe('01010');
    expect(() => ean13Modules('4006381333932')).toThrow();
  });

  it('builds TSPL from the tenant label layout, Latin text only', () => {
    const tspl = buildTspl(
      [{ productName: 'Classic "Polo"', size: 'M', colour: 'Navy', price: '549.00 EGP', barcode: '4006381333931', sku: 'POLO-01-NVY-M', copies: 3 }],
      { widthMm: 40, heightMm: 25, fields: ['productName', 'size', 'price', 'barcode'] },
    );
    expect(tspl).toContain('SIZE 40 mm,25 mm');
    expect(tspl).toContain('"Classic Polo"');
    expect(tspl).toContain('"EAN13"');
    expect(tspl).toContain('"549.00 EGP"');
    expect(tspl).not.toContain('POLO-01-NVY-M'); // sku not in the layout
    expect(tspl.trim().endsWith('PRINT 3,1')).toBe(true);
  });
});
