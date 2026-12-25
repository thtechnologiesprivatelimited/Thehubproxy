import { uploadFile, UploadError } from '../uploadFile';

/** Minimal XHR stand-in — the upload path never touches Expo's fetch. */
class FakeXHR {
  static last: FakeXHR;
  status = 200;
  responseText = '{"id":"m-1"}';
  timeout = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  opened: [string, string] = ['', ''];
  headers: Record<string, string> = {};
  sent: unknown = null;
  constructor() {
    FakeXHR.last = this;
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: unknown) {
    this.sent = body;
    queueMicrotask(() => this.onload?.());
  }
}

beforeEach(() => {
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR;
});

const file = { uri: 'file:///tmp/v.mp4', name: 'v.mp4', type: 'video/mp4' };

describe('uploadFile', () => {
  it('posts the file part to the right URL with the auth header', async () => {
    const out = await uploadFile<{ id: string }>({
      baseUrl: 'https://api.example',
      path: '/api/v1/media',
      file,
      fields: { kind: 'wastage_video' },
      headers: { Authorization: 'Bearer t' },
    });
    expect(out).toEqual({ id: 'm-1' });
    expect(FakeXHR.last.opened).toEqual(['POST', 'https://api.example/api/v1/media']);
    expect(FakeXHR.last.headers.Authorization).toBe('Bearer t');
  });

  // Setting it by hand omits the boundary, and the server then cannot split the
  // body — the platform must be left to add it.
  it('never sets Content-Type itself', async () => {
    await uploadFile({ baseUrl: '', path: '/x', file });
    expect(Object.keys(FakeXHR.last.headers).map((h) => h.toLowerCase())).not.toContain(
      'content-type',
    );
  });

  it('surfaces the server error message rather than a status code', async () => {
    class Failing extends FakeXHR {
      constructor() {
        super();
        this.status = 413;
        this.responseText = '{"error":"video is too large"}';
      }
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = Failing;
    await expect(uploadFile({ baseUrl: '', path: '/x', file })).rejects.toThrow('video is too large');
  });

  // The gate pass shipped without this header and was rejected by the server
  // with "Idempotency-Key header is required on mutating requests" — after the
  // gatekeeper had typed the count and attached the photographs. Five other
  // callers happened to pass one; requiring six people to remember is what
  // produced the sixth. It is generated here now, so the assertion is that a
  // caller passing NOTHING still gets one.
  it('always sends an Idempotency-Key, even when the caller passes no headers', async () => {
    await uploadFile({ baseUrl: '', path: '/x', file });
    expect(FakeXHR.last.headers['Idempotency-Key']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('still sends one when the caller passes other headers', async () => {
    await uploadFile({ baseUrl: '', path: '/x', file, headers: { Authorization: 'Bearer t' } });
    expect(FakeXHR.last.headers.Authorization).toBe('Bearer t');
    expect(FakeXHR.last.headers['Idempotency-Key']).toBeDefined();
  });

  it('gives each call its own key, so two arrivals are two records', async () => {
    await uploadFile({ baseUrl: '', path: '/x', file });
    const first = FakeXHR.last.headers['Idempotency-Key'];
    await uploadFile({ baseUrl: '', path: '/x', file });
    expect(FakeXHR.last.headers['Idempotency-Key']).not.toBe(first);
  });

  // The retry-onto-the-same-record case: an explicit key must win, or a caller
  // could not make a retry land on the record it already created.
  it('lets the caller override the key', async () => {
    await uploadFile({ baseUrl: '', path: '/x', file, idempotencyKey: 'op-42' });
    expect(FakeXHR.last.headers['Idempotency-Key']).toBe('op-42');
  });

  it('reports a lost connection distinctly from a timeout', async () => {
    class Offline extends FakeXHR {
      send() {
        queueMicrotask(() => this.onerror?.());
      }
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = Offline;
    const err = (await uploadFile({ baseUrl: '', path: '/x', file }).catch((e) => e)) as UploadError;
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toContain('No connection');
  });
});
