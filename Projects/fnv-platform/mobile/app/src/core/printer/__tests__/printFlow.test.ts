// printFlow → printerSettings → AsyncStorage (native): use the official mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import { ApiClient } from '../../api/client';
import type { LabelPayload } from '../../api/contracts';
import { PrintFailedError, printLabel } from '../printFlow';
import { PreviewTransport, type PrinterTransport } from '../transport';

const LABEL: LabelPayload = {
  itemName: 'Tomato',
  channelCode: '890123456789',
  symbology: 'EAN13',
  packSize: '2 kg',
  packDate: '2026-07-15',
  storeCode: 'ST-01',
  price: 40,
  grade: 'A',
  channel: 'Zepto',
  defaultCount: 20,
};

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

/** Fetch mock speaking the printer endpoints; records every call. */
function makeApi(): { api: ApiClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchMock = (async (url: string, init?: RequestInit) => {
    const path = url.replace('https://api.example.test', '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, path, body });

    let status = 404;
    let payload: unknown = { error: 'Not found' };
    if (method === 'GET' && path === '/api/v1/work-order-lines/wol-1/label') {
      status = 200;
      payload = LABEL;
    } else if (method === 'POST' && path === '/api/v1/work-order-lines/wol-1/print-jobs') {
      status = 201;
      payload = { id: 'pj-1', count: (body as { count: number }).count };
    } else if (method === 'PATCH' && path === '/api/v1/print-jobs/pj-1') {
      status = 200;
      payload = { id: 'pj-1', status: (body as { status: string }).status };
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
    } as Response;
  }) as unknown as typeof fetch;

  const api = new ApiClient({
    baseUrl: 'https://api.example.test',
    getToken: () => 'test-token',
    fetchFn: fetchMock,
    mockMode: false,
  });
  return { api, calls };
}

class ExplodingTransport implements PrinterTransport {
  readonly kind = 'exploding';
  async send(): Promise<void> {
    throw new Error('printer on fire');
  }
}

describe('printLabel', () => {
  it('renders, creates the job, sends via PreviewTransport and PATCHes printed', async () => {
    const { api, calls } = makeApi();
    const transport = new PreviewTransport();

    const result = await printLabel(api, 'wol-1', { transport });

    // Count defaults to the label's defaultCount.
    expect(result.count).toBe(20);
    expect(result.jobId).toBe('pj-1');
    expect(result.transportKind).toBe('preview');
    expect(result.payload).toContain('PRINT 20');
    expect(transport.lastPayload).toBe(result.payload);

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/v1/work-order-lines/wol-1/label',
      'POST /api/v1/work-order-lines/wol-1/print-jobs',
      'PATCH /api/v1/print-jobs/pj-1',
    ]);
    expect(calls[1].body).toEqual({ count: 20 });
    expect(calls[2].body).toEqual({ status: 'printed' });
  });

  it('honours an explicit count and forwards reprintOfId', async () => {
    const { api, calls } = makeApi();

    const result = await printLabel(api, 'wol-1', {
      transport: new PreviewTransport(),
      count: 5,
      reprintOfId: 'pj-0',
    });

    expect(result.count).toBe(5);
    expect(calls[1].body).toEqual({ count: 5, reprintOfId: 'pj-0' });
  });

  it('marks the job failed and rethrows a typed error when the transport throws', async () => {
    const { api, calls } = makeApi();

    await expect(
      printLabel(api, 'wol-1', { transport: new ExplodingTransport() }),
    ).rejects.toThrow(PrintFailedError);

    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).toEqual({ status: 'failed' });

    // Rerun to inspect the error payload (friendly message, preview kept).
    try {
      await printLabel(api, 'wol-1', { transport: new ExplodingTransport() });
      throw new Error('should have thrown');
    } catch (e) {
      const err = e as PrintFailedError;
      expect(err.name).toBe('PrintFailedError');
      expect(err.jobId).toBe('pj-1');
      expect(err.printerUnavailable).toBe(false);
      expect(err.message).toContain('printer on fire');
      expect(err.payload).toContain('PRINT 20');
    }
  });
});
