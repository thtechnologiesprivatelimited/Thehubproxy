import { ApiClient } from '../../../core/api/client';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import { packingEndpoint, submitPacking, type PackingPayload } from '../packingSubmit';

const PAYLOAD: PackingPayload = {
  inputQty: 20,
  goodQty: 18,
  packsProduced: 9,
  wastageQty: 1.5,
  shortageQty: 0.5,
  reasonCode: 'DAMAGED',
};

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

describe('submitPacking', () => {
  it('created: returns the 201 body with the new line status', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { id: 'pk-1', lineStatus: 'packed' }));
    const store = new InMemoryOutboxStore();

    const result = await submitPacking(makeApi(fetchMock), store, 'wol-1', PAYLOAD);

    expect(result).toEqual({ status: 'created', response: { id: 'pk-1', lineStatus: 'packed' } });
    expect(await store.all()).toHaveLength(0);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.example.test/api/v1/work-order-lines/wol-1/packing',
    );
  });

  it('offline fallback: a network error enqueues the exact request', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const store = new InMemoryOutboxStore();

    const result = await submitPacking(makeApi(fetchMock), store, 'wol-1', PAYLOAD);

    expect(result.status).toBe('queued');
    const ops = await store.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe(packingEndpoint('wol-1'));
    expect(ops[0].method).toBe('POST');
    expect(ops[0].entityKind).toBe('packing');
    expect(ops[0].payload).toEqual({
      inputQty: '20',
      goodQty: '18',
      packsProduced: 9,
      wastageQty: '1.5',
      shortageQty: '0.5',
      reasonCode: 'DAMAGED',
    });
  });

  it('rejected: actionable 400s surface verbatim and enqueue nothing', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(400, { error: 'Good + wastage + shortage must sum to 20 kg (got 19 kg)' }),
      );
    const store = new InMemoryOutboxStore();

    const result = await submitPacking(makeApi(fetchMock), store, 'wol-1', PAYLOAD);

    expect(result).toEqual({
      status: 'rejected',
      message: 'Good + wastage + shortage must sum to 20 kg (got 19 kg)',
    });
    expect(await store.all()).toHaveLength(0);
  });
});
