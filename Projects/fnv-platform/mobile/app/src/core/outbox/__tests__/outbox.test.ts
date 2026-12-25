import { ApiClient } from '../../api/client';
import { InMemoryOutboxStore } from '../InMemoryOutboxStore';
import { SyncEngine } from '../SyncEngine';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function makeEngine(fetchMock: jest.Mock) {
  const store = new InMemoryOutboxStore();
  const api = new ApiClient({
    baseUrl: 'https://api.example.test',
    getToken: () => 'test-token',
    fetchFn: fetchMock as unknown as typeof fetch,
  });
  return { store, engine: new SyncEngine(store, api) };
}

describe('SyncEngine.drain', () => {
  it('marks an op synced on 2xx and sends Idempotency-Key equal to opId', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const { store, engine } = makeEngine(fetchMock);

    const op = await store.enqueue({
      endpoint: '/api/v1/packing/work-orders',
      method: 'POST',
      payload: { crateId: 'c-1' },
      entityKind: 'workOrder',
    });

    const result = await engine.drain();

    expect(result).toEqual({ synced: 1, failed: 0, interrupted: false });
    const [ops] = [await store.all()];
    expect(ops).toHaveLength(1);
    expect(ops[0].state).toBe('synced');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.test/api/v1/packing/work-orders');
    expect(init.method).toBe('POST');
    expect(init.headers['Idempotency-Key']).toBe(op.opId);
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({ crateId: 'c-1' });
  });

  it('marks an op failed with attempts=1 and normalized error on a 500', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(500, { error: 'boom' }));
    const { store, engine } = makeEngine(fetchMock);

    await store.enqueue({
      endpoint: '/api/v1/packing/work-orders',
      method: 'POST',
      payload: { crateId: 'c-2' },
      entityKind: 'workOrder',
    });

    const result = await engine.drain();

    expect(result).toEqual({ synced: 0, failed: 1, interrupted: false });
    const ops = await store.all();
    expect(ops[0].state).toBe('failed');
    expect(ops[0].attempts).toBe(1);
    expect(ops[0].lastError).toBe('boom');
  });

  it('drains FIFO and keeps going past a failed op', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: 'first failed' }))
      .mockResolvedValueOnce(jsonResponse(201, { id: 'x' }));
    const { store, engine } = makeEngine(fetchMock);

    const first = await store.enqueue({
      endpoint: '/api/v1/a',
      method: 'POST',
      payload: { n: 1 },
      entityKind: 'a',
    });
    const second = await store.enqueue({
      endpoint: '/api/v1/b',
      method: 'POST',
      payload: { n: 2 },
      entityKind: 'b',
    });

    const result = await engine.drain();

    expect(result).toEqual({ synced: 1, failed: 1, interrupted: false });
    expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toBe(first.opId);
    expect(fetchMock.mock.calls[1][1].headers['Idempotency-Key']).toBe(second.opId);

    const ops = await store.all();
    expect(ops.find((o) => o.opId === first.opId)?.state).toBe('failed');
    expect(ops.find((o) => o.opId === second.opId)?.state).toBe('synced');
  });

  it('stops on a network error and leaves the op retryable', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const { store, engine } = makeEngine(fetchMock);

    await store.enqueue({
      endpoint: '/api/v1/a',
      method: 'POST',
      payload: { n: 1 },
      entityKind: 'a',
    });

    const result = await engine.drain();
    expect(result).toEqual({ synced: 0, failed: 0, interrupted: true });

    // Still retryable on the next drain.
    const next = await store.nextQueued();
    expect(next).not.toBeNull();
    expect(next?.attempts).toBe(0);
  });
});
