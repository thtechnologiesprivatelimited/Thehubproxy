import { buildStockInPayload, StockInValidationError } from '../stockInSubmit';

const base = {
  fulfilmentDate: '2026-07-20',
  vendorId: 'v-1',
  purchaseLineId: 'pl-1',
  itemId: 'i-1',
};

describe('buildStockInPayload', () => {
  it('crates mode: includes grossQty + crateCount, not netQty', () => {
    const payload = buildStockInPayload({
      ...base,
      weighMode: 'crates',
      rate: 18,
      grossQty: 104,
      crateCount: 4,
    });
    expect(payload).toEqual({ ...base, rate: '18', grossQty: '104', crateCount: 4 });
    expect(payload).not.toHaveProperty('netQty');
  });

  it('crates mode: defaults crateCount to 0 when omitted', () => {
    const payload = buildStockInPayload({ ...base, weighMode: 'crates', rate: 18, grossQty: 104 });
    expect(payload.crateCount).toBe(0);
  });

  it('loose mode: includes netQty, not grossQty/crateCount', () => {
    const payload = buildStockInPayload({ ...base, weighMode: 'loose', rate: 22, netQty: 96 });
    expect(payload).toEqual({ ...base, rate: '22', netQty: '96' });
    expect(payload).not.toHaveProperty('grossQty');
    expect(payload).not.toHaveProperty('crateCount');
  });

  it('rejects a non-positive or null rate', () => {
    for (const rate of [null, 0, -5, Number.NaN]) {
      expect(() =>
        buildStockInPayload({ ...base, weighMode: 'crates', rate, grossQty: 104, crateCount: 4 }),
      ).toThrow(StockInValidationError);
    }
  });

  it('crates mode: rejects a non-positive or null gross weight', () => {
    for (const grossQty of [null, 0, -1, Number.NaN]) {
      try {
        buildStockInPayload({ ...base, weighMode: 'crates', rate: 18, grossQty, crateCount: 4 });
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(StockInValidationError);
        expect((e as StockInValidationError).code).toBe('enterValidAmount');
      }
    }
  });

  it('loose mode: rejects a non-positive or null net weight', () => {
    for (const netQty of [null, 0, -1]) {
      expect(() => buildStockInPayload({ ...base, weighMode: 'loose', rate: 22, netQty })).toThrow(
        StockInValidationError,
      );
    }
  });
});
