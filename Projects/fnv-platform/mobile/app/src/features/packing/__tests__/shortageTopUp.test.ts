import { round3 } from '../../../core/util/number';

/**
 * Mirrors PackingLineView: a top-up drawn from stock is added to BOTH input and
 * good, because the server enforces good + wastage + shortage === input.
 *
 * inputQty is the packer's OWN typed input plus the top-up — it is NOT derived
 * from good + wastage + shortage. Deriving it made the balance rule
 * tautological: the server check could never fail, so an entry that did not
 * account for everything taken still saved and the difference silently left the
 * ledger. The screen now rejects an unbalanced entry before sending.
 */
function topUp(
  entry: { input: number; good: number; waste: number; short: number },
  extra: number,
) {
  return {
    inputQty: round3(entry.input + extra),
    goodQty: round3(entry.good + extra),
    wastageQty: entry.waste,
    shortageQty: entry.short,
  };
}

const balanced = (p: { inputQty: number; goodQty: number; wastageQty: number; shortageQty: number }) =>
  Math.abs(p.goodQty + p.wastageQty + p.shortageQty - p.inputQty) < 0.001;

describe('fulfilling a short pack from stock', () => {
  // 10 in, 8 good, 2 wasted. Target was 10, so pull 2 more off the shelf.
  it('keeps the server balance rule intact', () => {
    const p = topUp({ input: 10, good: 8, waste: 2, short: 0 }, 2);
    expect(p).toEqual({ inputQty: 12, goodQty: 10, wastageQty: 2, shortageQty: 0 });
    expect(balanced(p)).toBe(true);
  });

  // The whole point of recording waste is to measure it. Topping up must not
  // quietly shrink the loss figure to make the day look better.
  it('leaves the wastage and shortage figures untouched', () => {
    const p = topUp({ input: 10, good: 7, waste: 2, short: 1 }, 3);
    expect(p.wastageQty).toBe(2);
    expect(p.shortageQty).toBe(1);
    expect(balanced(p)).toBe(true);
  });

  it('is a no-op when nothing is taken from stock', () => {
    const p = topUp({ input: 10, good: 8, waste: 2, short: 0 }, 0);
    expect(p).toEqual({ inputQty: 10, goodQty: 8, wastageQty: 2, shortageQty: 0 });
  });

  // Decimal weights must not drift the sum past the server's tolerance.
  it('stays balanced on fractional weights', () => {
    const p = topUp({ input: 8.276, good: 7.5, waste: 0.776, short: 0 }, 0.724);
    expect(balanced(p)).toBe(true);
  });
});
