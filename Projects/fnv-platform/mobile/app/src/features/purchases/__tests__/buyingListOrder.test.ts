import type { ProgressRow } from '../../../core/api/contracts';
import { qtyOf } from '../../../core/util/number';

/** Mirrors the ordering in PurchasesScreen: still-to-buy first, done last. */
function order(rows: ProgressRow[]): ProgressRow[] {
  const left = rows.filter((r) => qtyOf(r.remaining) > 0);
  const done = rows.filter((r) => qtyOf(r.remaining) <= 0);
  return [...left, ...done];
}

const row = (nameEn: string, remaining: string | number): ProgressRow => ({
  itemId: nameEn,
  nameEn,
  nameHi: nameEn,
  baseUom: 'kg',
  required: '10',
  purchased: '0',
  remaining,
});

describe('buying list order', () => {
  it('sinks finished items and keeps what is left on top', () => {
    const out = order([row('Tomato', '0'), row('Onion', '5'), row('Apple', '0'), row('Potato', '2')]);
    expect(out.map((r) => r.nameEn)).toEqual(['Onion', 'Potato', 'Tomato', 'Apple']);
  });

  // The buyer works the list top-down and memorises where things are; two
  // half-bought items must not swap places just because one got closer to done.
  it('is stable within each group', () => {
    const out = order([row('B', '5'), row('A', '1'), row('C', '9')]);
    expect(out.map((r) => r.nameEn)).toEqual(['B', 'A', 'C']);
  });

  // The wire sends decimal strings: a raw sort would put "10" before "9", and
  // "0.5" must count as still-to-buy rather than done.
  it('treats decimal strings as numbers', () => {
    const out = order([row('Ten', '10'), row('Nine', '9'), row('Half', '0.5'), row('Zero', '0')]);
    expect(out.map((r) => r.nameEn)).toEqual(['Ten', 'Nine', 'Half', 'Zero']);
  });

  it('treats a negative remaining (over-bought) as done', () => {
    const out = order([row('Over', '-3'), row('Left', '4')]);
    expect(out.map((r) => r.nameEn)).toEqual(['Left', 'Over']);
  });
});
