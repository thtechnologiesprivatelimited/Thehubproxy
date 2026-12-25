import { ApiClient } from '../../../core/api/client';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import { rtvNoteEndpoint, submitRtvNote } from '../rtvSubmit';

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

describe('rtvNoteEndpoint', () => {
  it('targets the dispatch rtv-notes route', () => {
    expect(rtvNoteEndpoint('d-1')).toBe('/api/v1/dispatches/d-1/rtv-notes');
  });
});

describe('submitRtvNote', () => {
  it('sends qty as a string (dec field) and omits videoMediaId when absent', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { id: 'note-1' }));
    const api = makeApi(fetchMock);
    const outbox = new InMemoryOutboxStore();

    const res = await submitRtvNote(api, outbox, 'd-1', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 4.5, reasonCode: 'damaged' }],
    });

    expect(res.status).toBe('created');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.lines[0]).toEqual({ dispatchLineId: 'dl-1', qty: '4.5', reasonCode: 'damaged' });
    expect('videoMediaId' in body.lines[0]).toBe(false);
    expect(await outbox.all()).toHaveLength(0);
  });

  it('includes videoMediaId when a video was attached', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { id: 'n' }));
    const api = makeApi(fetchMock);
    const outbox = new InMemoryOutboxStore();

    await submitRtvNote(api, outbox, 'd-1', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 2, reasonCode: 'x', videoMediaId: 'm-9' }],
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).lines[0].videoMediaId).toBe('m-9');
  });

  it('queues the return in the outbox when the network is down', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const api = makeApi(fetchMock);
    const outbox = new InMemoryOutboxStore();

    const res = await submitRtvNote(api, outbox, 'd-2', {
      storeId: 'st-2',
      lines: [{ dispatchLineId: 'dl-2', qty: 1, reasonCode: 'damaged' }],
    });

    expect(res.status).toBe('queued');
    const ops = await outbox.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].entityKind).toBe('rtv_note');
    expect((ops[0].payload as { lines: { qty: string }[] }).lines[0].qty).toBe('1');
  });
});
