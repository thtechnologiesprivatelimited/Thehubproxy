import { availableUnits, factorFor } from '../../purchases/buyUnits';
import type { StockCurrentRow } from '../../../core/api/contracts';

/**
 * The stock screen now counts in whatever unit the stock is stacked in, using
 * the same conversion rule as the buying screen. These tests exist because the
 * rule is now shared across two screens through a structural type: if
 * StockCurrentRow ever stops satisfying it, this is what says so.
 */
const avocado: StockCurrentRow = {
  itemId: 'i-5',
  nameEn: 'Avocado',
  baseUom: 'piece',
  uomConversions: { tray: 20 },
  byGrade: { A: '80' },
  total: '80',
};

describe('counting in a non-base unit', () => {
  it('offers the base unit and every unit with a positive factor', () => {
    expect(availableUnits(avocado)).toEqual(['piece', 'tray']);
  });

  it('converts a tray count to the unit the ledger keeps', () => {
    const factor = factorFor(avocado, 'tray');
    expect(factor).toBe(20);
    // Four trays is what the user described: 4 × 20 = 80 pieces.
    expect(4 * (factor ?? 1)).toBe(80);
  });

  it('leaves a count in the base unit alone', () => {
    expect(factorFor(avocado, 'piece')).toBe(1);
  });

  it('does not invent a factor for a unit the item has no conversion for', () => {
    // null, not 1: silently treating a crate as one piece would post a count
    // off by whatever a crate actually holds. The screen never offers such a
    // unit, and this is the guard that keeps that true.
    expect(factorFor(avocado, 'crate')).toBeNull();
  });

  it('never offers a unit whose factor is zero or negative', () => {
    const broken: StockCurrentRow = {
      ...avocado,
      uomConversions: { tray: 20, ghost: 0, negative: -5 },
    };
    expect(availableUnits(broken)).toEqual(['piece', 'tray']);
  });

  it('works when the server sends no conversions at all', () => {
    const plain: StockCurrentRow = { ...avocado, uomConversions: undefined };
    expect(availableUnits(plain)).toEqual(['piece']);
    expect(factorFor(plain, 'piece')).toBe(1);
  });
});
