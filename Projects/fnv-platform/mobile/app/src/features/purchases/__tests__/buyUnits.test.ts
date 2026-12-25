import type { Item } from '../../../core/api/contracts';
import { availableUnits, factorFor } from '../buyUnits';

const item = (over: Partial<Item> = {}): Item => ({
  id: 'i-1',
  productCode: 'ONI',
  nameEn: 'Onion',
  nameHi: 'Pyaaz',
  baseUom: 'kg',
  crateKg: null,
  uomConversions: { sack: 25, bag: 5, crate: 20 },
  ...over,
});

describe('units a purchase can be recorded in', () => {
  it('offers the item unit and every configured one', () => {
    expect(availableUnits(item())).toEqual(['kg', 'sack', 'bag', 'crate']);
  });

  // The unit the buyer tapped on the buying list leads, so the default answer
  // is the one the list asked for.
  it('puts the buying list unit first', () => {
    expect(availableUnits(item(), 'piece')[0]).toBe('piece');
  });

  it('does not repeat the buying list unit when it is already the item unit', () => {
    expect(availableUnits(item(), 'kg')).toEqual(['kg', 'sack', 'bag', 'crate']);
  });

  it('ignores a unit whose factor is zero or missing', () => {
    const it2 = item({ uomConversions: { sack: 25, broken: 0, alsoBroken: -1 } });
    expect(availableUnits(it2)).toEqual(['kg', 'sack']);
  });

  it('copes with an item that has no conversions at all', () => {
    expect(availableUnits(item({ uomConversions: null }))).toEqual(['kg']);
  });

  it('converts a configured unit, and the base unit as one', () => {
    expect(factorFor(item(), 'sack')).toBe(25);
    expect(factorFor(item(), 'kg')).toBe(1);
  });

  // Null is a real answer: a count-ordered line is in pieces the item's map
  // cannot weigh, so the purchase is recorded in pieces rather than converted
  // into a weight nobody measured.
  it('returns null for a unit nothing can convert', () => {
    expect(factorFor(item(), 'piece')).toBeNull();
    expect(factorFor(item(), 'wheelbarrow')).toBeNull();
  });
});
