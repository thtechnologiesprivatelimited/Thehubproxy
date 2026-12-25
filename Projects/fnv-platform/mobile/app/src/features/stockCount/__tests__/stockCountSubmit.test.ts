import { ApiClient } from '../../../core/api/client';
import type { StockCountResponse } from '../../../core/api/contracts';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import {
  buildStockCountPayload,
  computeVariance,
  StockCountValidationError,
  STOCK_COUNTS_ENDPOINT,
  submitStockCount,
} from '../stockCountSubmit';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function makeApi(fetchMock: jest.Mock) {
  return new ApiClient({
    baseUrl: 'https://api.example.test',
    getToken: () => 'test-token',
    fetchFn: fetchMock as unknown as typeof fetch,
    mockMode: false,
  });
}

describe('computeVariance', () => {
  it('is counted − system (negative means shrinkage)', () => {
    expect(computeVariance(100, 92)).toBe(-8);
    expect(computeVariance(100, 115)).toBe(15);
    expect(computeVariance(50, 50)).toBe(0);
  });

  it('rounds to 2 decimals like the shared number util', () => {
    expect(computeVariance(10.005, 10)).toBe(-0.01);
    expect(computeVariance(0, 33.333)).toBe(33.33);
  });
});

describe('buildStockCountPayload (validator/builder)', () => {
  const base = { itemId: 'i-1', grade: 'A' as const, countedQty: 92, reason: 'spoilage' };

  it('serializes countedQty to a string and trims the reason', () => {
    const payload = buildStockCountPayload({ ...base, countedQty: 92, reason: '  spoilage  ' });
    expect(payload).toEqual({ itemId: 'i-1', grade: 'A', countedQty: '92', reason: 'spoilage' });
  });

  it('rejects a blank reason with code reasonRequired', () => {
    for (const reason of ['', '   ']) {
      try {
        buildStockCountPayload({ ...base, reason });
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(StockCountValidationError);
        expect((e as StockCountValidationError).code).toBe('reasonRequired');
      }
    }
  });

  it('rejects a negative or non-finite count with code enterValidCount', () => {
    for (const countedQty of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      try {
        buildStockCountPayload({ ...base, countedQty });
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(StockCountValidationError);
        expect((e as StockCountValidationError).code).toBe('enterValidCount');
      }
    }
  });

  it('accepts a count of exactly zero (a full shrinkage write-off)', () => {
    const payload = buildStockCountPayload({ ...base, countedQty: 0 });
    expect(payload.countedQty).toBe('0');
  });
});

describe('submitStockCount', () => {
  const payload = buildStockCountPayload({
    itemId: 'i-1',
    grade: 'A',
    countedQty: 92,
    reason: 'spoilage',
  });

  const createdBody: StockCountResponse = {
    id: 'sc-1',
    grade: 'A',
    systemQty: '100',
    countedQty: '92',
    variance: '-8',
    newQty: '92',
  };

  it('created: returns the 201 body and enqueues nothing', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, createdBody));
    const store = new InMemoryOutboxStore();

    const result = await submitStockCount(makeApi(fetchMock), store, payload);

    expect(result).toEqual({ status: 'created', response: createdBody });
    expect(await store.all()).toHaveLength(0);
  });

  it('offline fallback: a network error enqueues the exact request into the outbox', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const store = new InMemoryOutboxStore();

    const result = await submitStockCount(makeApi(fetchMock), store, payload);

    expect(result.status).toBe('queued');
    const ops = await store.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe(STOCK_COUNTS_ENDPOINT);
    expect(ops[0].method).toBe('POST');
    expect(ops[0].entityKind).toBe('stockCount');
    expect(ops[0].state).toBe('queued');
    expect(ops[0].payload).toEqual(payload);
    if (result.status === 'queued') {
      expect(result.opId).toBe(ops[0].opId);
    }
  });

  it('rejected: an HTTP error surfaces the server message and queues nothing', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(400, { error: 'reason is required' }));
    const store = new InMemoryOutboxStore();

    const result = await submitStockCount(makeApi(fetchMock), store, payload);

    expect(result).toEqual({ status: 'rejected', message: 'reason is required' });
    expect(await store.all()).toHaveLength(0);
  });
});
