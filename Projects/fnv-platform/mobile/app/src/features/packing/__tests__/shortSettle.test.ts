import { round3 } from '../../../core/util/number';

/**
 * Mirrors the settle logic in PackingLineView. A line short of its target has
 * exactly two honest endings: cover it from stock, or send less and say so.
 */
function settle(target: number, good: number, onHand: number, takeFromStock: number) {
  const shortfall = round3(Math.max(target - good, 0));
  const coverable = round3(Math.min(shortfall, onHand));
  const took = Math.min(takeFromStock, onHand);
  return {
    shortfall,
    coverable,
    stillShort: round3(Math.max(shortfall - took, 0)),
    offersStock: coverable > 0,
  };
}

describe('settling a short pack', () => {
  // 10 kg ordered, 2 kg lost, 5 kg on the shelf → the shelf can cover it.
  it('offers only what the shelf can actually cover', () => {
    const s = settle(10, 8, 5, 2);
    expect(s.shortfall).toBe(2);
    expect(s.coverable).toBe(2);
    expect(s.stillShort).toBe(0);
  });

  // Shelf holds less than the gap: cover part, and the rest is still short.
  it('caps the offer at stock and keeps warning about the remainder', () => {
    const s = settle(10, 8, 0.5, 2);
    expect(s.coverable).toBe(0.5);
    expect(s.stillShort).toBe(1.5);
    expect(s.offersStock).toBe(true);
  });

  // Nothing on the shelf: there is no stock option, only pack-short.
  it('offers no stock option when the shelf is empty', () => {
    const s = settle(10, 8, 0, 0);
    expect(s.offersStock).toBe(false);
    expect(s.stillShort).toBe(2);
  });

  // Taking a partial amount must still warn — a half-fix is not a fix.
  it('still warns when only part of the gap is covered', () => {
    expect(settle(10, 8, 5, 1).stillShort).toBe(1);
  });

  it('is settled when nothing was lost', () => {
    expect(settle(10, 10, 5, 0).shortfall).toBe(0);
  });
});
