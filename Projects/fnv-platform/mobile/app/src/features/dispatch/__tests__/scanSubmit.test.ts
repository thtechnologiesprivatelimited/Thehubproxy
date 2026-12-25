import { ApiClient } from '../../../core/api/client';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import { gateScanEndpoint, submitGateScan, validateBarcode } from '../scanSubmit';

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

describe('gateScanEndpoint', () => {
  it('targets the dispatch line scan route', () => {
    expect(gateScanEndpoint('dl-9')).toBe('/api/v1/dispatch-lines/dl-9/scan');
  });
});

describe('validateBarcode', () => {
  it('rejects empty / whitespace and accepts real codes', () => {
    expect(validateBarcode('')).toBe(false);
    expect(validateBarcode('   ')).toBe(false);
    expect(validateBarcode('  CRT-1 ')).toBe(true);
  });
});

describe('submitGateScan', () => {
  it('POSTs the trimmed barcode and returns the running count', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { ok: true, scanCount: 3 }));
    const api = makeApi(fetchMock);
    const outbox = new InMemoryOutboxStore();

    const res = await submitGateScan(api, outbox, 'dl-1', '  CRT-42  ');

    expect(res).toEqual({ status: 'created', scanCount: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/api/v1/dispatch-lines/dl-1/scan');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ barcode: 'CRT-42' });
    expect(await outbox.all()).toHaveLength(0);
  });

  it('queues the scan in the outbox when the network is down', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const api = makeApi(fetchMock);
    const outbox = new InMemoryOutboxStore();

    const res = await submitGateScan(api, outbox, 'dl-7', 'CRT-9');

    expect(res).toEqual({ status: 'queued' });
    const ops = await outbox.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe('/api/v1/dispatch-lines/dl-7/scan');
    expect(ops[0].payload).toEqual({ barcode: 'CRT-9' });
    expect(ops[0].entityKind).toBe('gate_scan');
  });
});

/**
 * The barcode used to be free text: anything non-empty counted as a valid gate
 * scan, so the check proved somebody pressed a button, not that the right goods
 * went on the van. The server now compares it with the code the label was
 * printed from and reports the verdict; these assertions are about carrying
 * that verdict to the person holding the box.
 */
describe('submitGateScan reports whether the box was the right one', () => {
  it('passes a mismatch and the expected code back to the caller', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(201, { ok: true, scanCount: 1, matched: false, expected: 'BLK-APL' }),
    );
    const res = await submitGateScan(
      makeApi(fetchMock), new InMemoryOutboxStore(), 'dl-1', 'SOME-OTHER-BOX',
    );

    expect(res).toMatchObject({ status: 'created', matched: false, expected: 'BLK-APL' });
  });

  it('reports a match without nagging about the expected code', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(201, { ok: true, scanCount: 1, matched: true }),
    );
    const res = await submitGateScan(
      makeApi(fetchMock), new InMemoryOutboxStore(), 'dl-1', 'BLK-APL',
    );

    expect(res).toMatchObject({ status: 'created', matched: true });
    expect((res as { expected?: string }).expected).toBeUndefined();
  });

  // The distinction that keeps the warning worth reading: an item with no code
  // on this store's channel cannot be checked, and "unknown" must not render as
  // "wrong" — a warning that cries wolf is one the gatekeeper learns to ignore.
  it('keeps "nothing to compare" distinct from "mismatch"', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(201, { ok: true, scanCount: 1, matched: null }),
    );
    const res = await submitGateScan(
      makeApi(fetchMock), new InMemoryOutboxStore(), 'dl-1', 'ANY',
    );

    expect((res as { matched?: boolean | null }).matched).not.toBe(false);
  });

  // A gate with no signal still has to load the van; the scan queues and there
  // is no verdict yet to show.
  it('claims no verdict when the scan is queued offline', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('offline'));
    const res = await submitGateScan(
      makeApi(fetchMock), new InMemoryOutboxStore(), 'dl-1', 'BLK-APL',
    );

    expect(res.status).toBe('queued');
    expect((res as { matched?: boolean | null }).matched).toBeUndefined();
  });
});
