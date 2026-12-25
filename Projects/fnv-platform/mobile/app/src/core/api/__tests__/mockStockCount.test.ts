import type { StockCountResponse, StockCurrentResponse } from '../contracts';
import { handleMockRequest, resetMockState } from '../mockServer';

async function call(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) {
  const res = await handleMockRequest(path, method, body);
  if (!res) throw new Error(`Mock did not handle ${method} ${path}`);
  return res;
}

beforeEach(() => {
  resetMockState();
});

describe('mock stock/current', () => {
  it('lists items with per-grade decimal-string balances and a total', async () => {
    const res = await call('/api/v1/stock/current');
    const data = res.data as StockCurrentResponse;
    const tomato = data.stock.find((row) => row.itemId === 'i-1');

    expect(tomato?.nameEn).toBe('Tomato');
    // Balances and total are STRINGS per the contract.
    expect(tomato?.byGrade).toEqual({ A: '100', B: '40', U: '12' });
    expect(tomato?.total).toBe('152');
    // An item with only some grades omits the empty ones.
    const onion = data.stock.find((row) => row.itemId === 'i-2');
    expect(onion?.byGrade).toEqual({ A: '80', U: '6' });
  });
});

describe('mock stock/counts', () => {
  it('computes variance = counted − system against the tracked qty (100 → 92 = −8)', async () => {
    const res = await call('/api/v1/stock/counts', 'POST', {
      itemId: 'i-1', grade: 'A', countedQty: '92', reason: 'spoilage',
    });
    const data = res.data as StockCountResponse;

    expect(res.status).toBe(201);
    expect(data.systemQty).toBe('100');
    expect(data.countedQty).toBe('92');
    expect(data.variance).toBe('-8');
    expect(data.newQty).toBe('92');
  });

  it('overwrites the balance so a later read sees the counted qty', async () => {
    await call('/api/v1/stock/counts', 'POST', {
      itemId: 'i-1', grade: 'A', countedQty: '92', reason: 'spoilage',
    });
    const after = (await call('/api/v1/stock/current')).data as StockCurrentResponse;
    const tomato = after.stock.find((row) => row.itemId === 'i-1');

    expect(tomato?.byGrade.A).toBe('92');
    // Total reflects the new A balance (92 + 40 + 12).
    expect(tomato?.total).toBe('144');
  });

  it('rejects a blank reason and a negative count with 400', async () => {
    const noReason = await call('/api/v1/stock/counts', 'POST', {
      itemId: 'i-1', grade: 'A', countedQty: '5', reason: '   ',
    });
    expect(noReason.status).toBe(400);

    const negative = await call('/api/v1/stock/counts', 'POST', {
      itemId: 'i-1', grade: 'A', countedQty: '-3', reason: 'x',
    });
    expect(negative.status).toBe(400);
  });
});
