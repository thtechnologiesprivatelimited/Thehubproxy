import type { ProgressRow } from '../../../core/api/contracts';
import { groupBuyList, needsExpanding, remainingSummary } from '../groupBuyList';

const row = (
  itemId: string,
  nameEn: string,
  baseUom: string,
  remaining: string | number,
): ProgressRow => ({
  itemId,
  nameEn,
  nameHi: nameEn,
  baseUom,
  required: '10',
  purchased: '0',
  remaining,
});

describe('buying list grouping', () => {
  // The client's screenshot: "Banana 3 pcs" twice, both labelled kg, one asking
  // for 8510 and one for 120. Two units of one product, shown as two products.
  it('shows one entry per product, not one per unit', () => {
    const out = groupBuyList([
      row('itm_banana', 'Banana', 'piece', '3'),
      row('itm_banana', 'Banana', 'kg', '2'),
      row('itm_apple', 'Apple', 'kg', '5'),
    ]);
    expect(out.map((g) => g.nameEn)).toEqual(['Banana', 'Apple']);
    expect(out[0].units.map((u) => u.baseUom)).toEqual(['piece', 'kg']);
  });

  it('keeps still-to-buy above finished, stable within each side', () => {
    const out = groupBuyList([
      row('a', 'Tomato', 'kg', '0'),
      row('b', 'Onion', 'kg', '5'),
      row('c', 'Apple', 'kg', '0'),
      row('d', 'Potato', 'kg', '2'),
    ]);
    expect(out.map((g) => g.nameEn)).toEqual(['Onion', 'Potato', 'Tomato', 'Apple']);
  });

  // A product is only finished when every unit of it is. Treating one bought
  // unit as the whole product done would sink a line the buyer still owes.
  it('counts a product as done only when every unit is done', () => {
    const out = groupBuyList([
      row('itm_banana', 'Banana', 'piece', '0'),
      row('itm_banana', 'Banana', 'kg', '2'),
      row('itm_apple', 'Apple', 'kg', '0'),
    ]);
    expect(out.map((g) => g.nameEn)).toEqual(['Banana', 'Apple']);
    expect(out[0].done).toBe(false);
    expect(out[1].done).toBe(true);
  });

  it('treats decimal strings as numbers, and over-bought as done', () => {
    const out = groupBuyList([
      row('a', 'Half', 'kg', '0.5'),
      row('b', 'Over', 'kg', '-3'),
    ]);
    expect(out.map((g) => g.nameEn)).toEqual(['Half', 'Over']);
    expect(out[1].done).toBe(true);
  });

  // Most products are bought in one unit. Making the buyer open a drawer to
  // reveal a single line would charge every item on a 150-item list for the
  // handful that need it.
  it('only asks to be opened when there is more than one unit', () => {
    const [banana, apple] = groupBuyList([
      row('itm_banana', 'Banana', 'piece', '3'),
      row('itm_banana', 'Banana', 'kg', '2'),
      row('itm_apple', 'Apple', 'kg', '5'),
    ]);
    expect(needsExpanding(banana)).toBe(true);
    expect(needsExpanding(apple)).toBe(false);
  });

  // Never a single total: 3 pieces plus 2 kg is five of nothing.
  it('summarises what is left per unit and never sums across them', () => {
    const [banana] = groupBuyList([
      row('itm_banana', 'Banana', 'piece', '3'),
      row('itm_banana', 'Banana', 'kg', '2'),
    ]);
    expect(remainingSummary(banana)).toBe('3 piece · 2 kg');
    expect(remainingSummary(banana)).not.toContain('5');
  });

  it('leaves finished units out of the summary', () => {
    const [banana] = groupBuyList([
      row('itm_banana', 'Banana', 'piece', '0'),
      row('itm_banana', 'Banana', 'kg', '2'),
    ]);
    expect(remainingSummary(banana)).toBe('2 kg');
  });
});
