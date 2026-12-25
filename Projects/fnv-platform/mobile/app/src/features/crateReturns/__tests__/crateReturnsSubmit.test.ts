import { ApiClient } from '../../../core/api/client';
import type { CreateVendorReturnResponse } from '../../../core/api/contracts';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import {
  buildCrateReturn,
  CRATE_STORE_RETURNS_ENDPOINT,
  CRATE_VENDOR_RETURNS_ENDPOINT,
  CrateReturnValidationError,
  submitCrateReturn,
  type CrateReturnDraft,
} from '../crateReturnsSubmit';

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

const vendorDraft: CrateReturnDraft = {
  party: 'vendor',
  partyId: 'v-1',
  assetType: 'crate',
  count: 12,
};

describe('buildCrateReturn (validator/router)', () => {
  it('vendor → vendor-returns endpoint with vendorId', () => {
    const req = buildCrateReturn(vendorDraft);
    expect(req.endpoint).toBe(CRATE_VENDOR_RETURNS_ENDPOINT);
    expect(req.entityKind).toBe('crateVendorReturn');
    expect(req.payload).toEqual({ vendorId: 'v-1', assetType: 'crate', count: 12 });
  });

  it('store → store-returns endpoint with storeId', () => {
    const req = buildCrateReturn({ party: 'store', partyId: 'st-2', assetType: 'insulated_box', count: 3 });
    expect(req.endpoint).toBe(CRATE_STORE_RETURNS_ENDPOINT);
    expect(req.entityKind).toBe('crateStoreReturn');
    expect(req.payload).toEqual({ storeId: 'st-2', assetType: 'insulated_box', count: 3 });
  });

  it('rejects an empty party id with code selectParty', () => {
    try {
      buildCrateReturn({ ...vendorDraft, partyId: '' });
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(CrateReturnValidationError);
      expect((e as CrateReturnValidationError).code).toBe('selectParty');
    }
  });

  it('rejects zero, negative and non-integer counts with code enterValidCount', () => {
    for (const count of [0, -2, 1.5, Number.NaN]) {
      try {
        buildCrateReturn({ ...vendorDraft, count });
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(CrateReturnValidationError);
        expect((e as CrateReturnValidationError).code).toBe('enterValidCount');
      }
    }
  });
});

describe('submitCrateReturn', () => {
  const req = buildCrateReturn(vendorDraft);

  it('created: returns the 201 body and enqueues nothing', async () => {
    const body: CreateVendorReturnResponse = { ok: true };
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, body));
    const store = new InMemoryOutboxStore();

    const result = await submitCrateReturn(makeApi(fetchMock), store, req);

    expect(result).toEqual({ status: 'created', response: body });
    expect(await store.all()).toHaveLength(0);
  });

  it('offline fallback: a network error enqueues the exact request into the outbox', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const store = new InMemoryOutboxStore();

    const result = await submitCrateReturn(makeApi(fetchMock), store, req);

    expect(result.status).toBe('queued');
    const ops = await store.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe(CRATE_VENDOR_RETURNS_ENDPOINT);
    expect(ops[0].method).toBe('POST');
    expect(ops[0].entityKind).toBe('crateVendorReturn');
    expect(ops[0].state).toBe('queued');
    expect(ops[0].payload).toEqual({ vendorId: 'v-1', assetType: 'crate', count: 12 });
    if (result.status === 'queued') {
      expect(result.opId).toBe(ops[0].opId);
    }
  });

  it('rejected: a 409 over-return surfaces the server message and queues nothing', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(409, { error: 'Only 5 crate(s) outstanding for this vendor' }));
    const store = new InMemoryOutboxStore();

    const result = await submitCrateReturn(makeApi(fetchMock), store, req);

    expect(result).toEqual({
      status: 'rejected',
      message: 'Only 5 crate(s) outstanding for this vendor',
    });
    expect(await store.all()).toHaveLength(0);
  });
});
