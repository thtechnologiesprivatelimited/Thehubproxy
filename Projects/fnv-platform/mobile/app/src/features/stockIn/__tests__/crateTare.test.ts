import { buildStockInPayload, StockInValidationError } from '../stockInSubmit';

const base = {
  fulfilmentDate: '2026-07-25',
  vendorId: 'v-1',
  purchaseLineId: 'pl-1',
  itemId: 'i-1',
  weighMode: 'crates' as const,
  rate: 20,
};

describe('crate tare on stock-in', () => {
  // Untouched field: the server keeps applying its own tare, exactly as before.
  it('omits tareQty when the operator does not override it', () => {
    const p = buildStockInPayload({ ...base, grossQty: 26, crateCount: 2 });
    expect(p.grossQty).toBe('26');
    expect(p.crateCount).toBe(2);
    expect(p.tareQty).toBeUndefined();
  });

  // The whole point: 2 crates at 1kg + 1 at 1.5kg cannot be said as a count.
  it('sends the measured weight of a mixed load', () => {
    const p = buildStockInPayload({ ...base, grossQty: 26.5, crateCount: 3, tareQty: 3.5 });
    expect(p.tareQty).toBe('3.5');
    // crateCount still travels: the vendor is owed back a COUNT, not a weight.
    expect(p.crateCount).toBe(3);
  });

  // 0 is a real answer (produce straight onto the scale) and must survive the
  // falsy check that `!tare` would fail.
  it('treats a zero tare as given, not as absent', () => {
    const p = buildStockInPayload({ ...base, grossQty: 10, crateCount: 0, tareQty: 0 });
    expect(p.tareQty).toBe('0');
  });

  // A tare at or above the gross would book zero or negative stock.
  it('rejects a tare that swallows the whole load', () => {
    expect(() =>
      buildStockInPayload({ ...base, grossQty: 3, crateCount: 2, tareQty: 3 }),
    ).toThrow(StockInValidationError);
  });
});
