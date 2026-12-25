import type { WorkOrderLine } from '../../../core/api/contracts';
import { distributePacking } from '../distribute';

function line(over: Partial<WorkOrderLine>): WorkOrderLine {
  return {
    id: over.id ?? Math.random().toString(36).slice(2),
    itemId: 'i1',
    nameEn: 'X',
    nameHi: 'X',
    grade: 'A',
    targetQty: 0,
    packCount: null,
    storeCode: 'S1',
    status: 'assigned',
    packedQty: 0,
    uomMode: 'kg',
    kgPerPack: null,
    unitsPerPack: null,
    ...over,
  };
}

describe('distributePacking', () => {
  const A = line({ id: 'a', storeCode: 'S1', targetQty: 40 });
  const B = line({ id: 'b', storeCode: 'S2', targetQty: 20 });

  it('a full pack fills both stores to their targets', () => {
    const out = distributePacking([A, B], { input: 60, good: 60, waste: 0, short: 0, packs: 60 });
    expect(out).toHaveLength(2);
    expect(out.find((l) => l.lineId === 'a')).toMatchObject({ input: 40, good: 40, waste: 0, short: 0 });
    expect(out.find((l) => l.lineId === 'b')).toMatchObject({ input: 20, good: 20, waste: 0, short: 0 });
    expect(out.reduce((s, l) => s + l.packs, 0)).toBe(60);
  });

  it('each line balances input === good + waste + short', () => {
    const out = distributePacking([A, B], { input: 60, good: 52, waste: 3, short: 5, packs: 52 });
    for (const l of out) expect(l.good + l.waste + l.short).toBeCloseTo(l.input, 6);
    expect(out.reduce((s, l) => s + l.good, 0)).toBeCloseTo(52, 6);
    expect(out.reduce((s, l) => s + l.waste, 0)).toBeCloseTo(3, 6);
    expect(out.reduce((s, l) => s + l.short, 0)).toBeCloseTo(5, 6);
  });

  it('a shortage lands on the last store, first store served in full', () => {
    // Only 45 of 60 packed: store A (40) full, store B (20) gets the remaining 5.
    const out = distributePacking([A, B], { input: 45, good: 45, waste: 0, short: 0, packs: 45 });
    expect(out.find((l) => l.lineId === 'a')).toMatchObject({ input: 40, good: 40 });
    expect(out.find((l) => l.lineId === 'b')).toMatchObject({ input: 5, good: 5 });
  });

  it('an over-pack beyond the day’s need rides on the last line', () => {
    const out = distributePacking([A, B], { input: 70, good: 70, waste: 0, short: 0, packs: 70 });
    expect(out.find((l) => l.lineId === 'a')!.input).toBe(40);
    expect(out.find((l) => l.lineId === 'b')!.input).toBe(30); // 20 need + 10 over
  });

  it('respects work already packed on a line (tops up remaining only)', () => {
    const partial = line({ id: 'a', storeCode: 'S1', targetQty: 40, packedQty: 30 });
    const out = distributePacking([partial, B], { input: 30, good: 30, waste: 0, short: 0, packs: 30 });
    // A only needs 10 more; B needs 20 → 10 + 20 = 30.
    expect(out.find((l) => l.lineId === 'a')!.input).toBe(10);
    expect(out.find((l) => l.lineId === 'b')!.input).toBe(20);
  });

  it('handles fractional weights without drift', () => {
    const w1 = line({ id: 'a', storeCode: 'S1', targetQty: 0.265 });
    const w2 = line({ id: 'b', storeCode: 'S2', targetQty: 0.135 });
    const out = distributePacking([w1, w2], { input: 0.4, good: 0.35, waste: 0.05, short: 0, packs: 0 });
    for (const l of out) expect(l.good + l.waste + l.short).toBeCloseTo(l.input, 6);
    expect(out.reduce((s, l) => s + l.input, 0)).toBeCloseTo(0.4, 6);
  });
});
