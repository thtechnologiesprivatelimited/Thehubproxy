import { buildPurchasePayload } from '../purchaseSubmit';
import { groupBuyList } from '../groupBuyList';
import type { ProgressRow } from '../../../core/api/contracts';

const line = (over: Partial<Parameters<typeof buildPurchasePayload>[0]['lines'][0]> = {}) => ({
  itemId: 'i-1',
  qty: 10,
  rate: 25,
  rateStatus: 'final' as const,
  cratesTaken: 0,
  ...over,
});

const base = { vendorId: 'v-1', fulfilmentDate: '2026-09-02', payment: { kind: 'credit' as const } };

describe('buying a product that covers several SKUs', () => {
  it('sends the group so the server can split the quantity', () => {
    const payload = buildPurchasePayload({
      ...base,
      lines: [line({ buyGroup: 'Baby Potato' })],
    });
    expect(payload.lines[0].buyGroup).toBe('Baby Potato');
    // itemId still travels: the phone shows and edits the line offline, and
    // the server ignores it once a group is present.
    expect(payload.lines[0].itemId).toBe('i-1');
    expect(payload.lines[0].qty).toBe('10');
  });

  it('omits the field entirely for an ordinary item', () => {
    const payload = buildPurchasePayload({ ...base, lines: [line()] });
    expect('buyGroup' in payload.lines[0]).toBe(false);
  });
});

const row = (over: Partial<ProgressRow>): ProgressRow => ({
  itemId: 'i-1',
  nameEn: 'Baby Potato',
  nameHi: 'Baby Potato',
  baseUom: 'kg',
  required: '10',
  purchased: '0',
  remaining: '10',
  ordered: '10',
  ...over,
});

describe('the buying list', () => {
  it('shows one card for a product group, not one per SKU', () => {
    // The server has already summed the SKUs into a single row per unit; the
    // list must key on the group so those units share one card.
    const groups = groupBuyList([
      row({ buyGroup: 'Baby Potato', memberCount: 2, baseUom: 'kg' }),
      row({ itemId: 'i-9', nameEn: 'Okra', nameHi: 'Okra' }),
    ]);
    expect(groups).toHaveLength(2);
    const potato = groups.find((g) => g.nameEn === 'Baby Potato');
    expect(potato?.buyGroup).toBe('Baby Potato');
    expect(groups.find((g) => g.nameEn === 'Okra')?.buyGroup).toBeUndefined();
  });

  it('keeps a group whose SKUs are bought in different units as separate lines', () => {
    // Kilos and pieces are never added. The server sends one row per unit and
    // the card shows them separately, as it already does for a single item.
    const groups = groupBuyList([
      row({ buyGroup: 'Lemon', nameEn: 'Lemon', baseUom: 'piece', required: '42' }),
      row({ buyGroup: 'Lemon', nameEn: 'Lemon', baseUom: 'kg', required: '4' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].units).toHaveLength(2);
    expect(groups[0].units.map((u) => u.baseUom).sort()).toEqual(['kg', 'piece']);
  });
});
