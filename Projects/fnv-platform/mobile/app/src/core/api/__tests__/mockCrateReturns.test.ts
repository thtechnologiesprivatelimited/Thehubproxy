import type { CrateBalancesResponse, CreateVendorReturnResponse } from '../contracts';
import { crateStores, crateVendors } from '../contracts';
import { handleMockRequest, resetMockState } from '../mockServer';

async function call(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) {
  const res = await handleMockRequest(path, method, body);
  if (!res) throw new Error(`Mock did not handle ${method} ${path}`);
  return res;
}

beforeEach(() => {
  resetMockState();
});

describe('mock crate balances + vendor returns (FR-CRT-03/05/06)', () => {
  it('balances lists vendors with outstanding crates and omits settled ones', async () => {
    const data = (await call('/api/v1/crates/balances')).data as CrateBalancesResponse;
    const byId = Object.fromEntries(crateVendors(data).map((v) => [v.vendorId, v.crates]));
    expect(byId['v-1']).toBe('40');
    expect(byId['v-2']).toBe('15');
    expect(byId['v-3']).toBeUndefined(); // 0 outstanding → filtered out
    expect(crateStores(data).length).toBeGreaterThan(0);
  });

  it('a vendor return decrements the outstanding balance', async () => {
    const res = await call('/api/v1/crates/vendor-returns', 'POST', {
      vendorId: 'v-1',
      assetType: 'crate',
      count: 10,
    });
    expect(res.status).toBe(201);
    expect((res.data as CreateVendorReturnResponse).ok).toBe(true);

    const after = (await call('/api/v1/crates/balances')).data as CrateBalancesResponse;
    expect(crateVendors(after).find((v) => v.vendorId === 'v-1')?.crates).toBe('30');
  });

  it('rejects a return beyond the outstanding balance with 409 naming the balance', async () => {
    const res = await call('/api/v1/crates/vendor-returns', 'POST', {
      vendorId: 'v-1',
      assetType: 'crate',
      count: 999,
    });
    expect(res.status).toBe(409);
    expect(res.error).toMatch(/outstanding/i);
  });

  it('rejects an unknown vendor (404), a bad asset (400) and a bad count (400)', async () => {
    expect(
      (await call('/api/v1/crates/vendor-returns', 'POST', { vendorId: 'nope', assetType: 'crate', count: 1 })).status,
    ).toBe(404);
    expect(
      (await call('/api/v1/crates/vendor-returns', 'POST', { vendorId: 'v-1', assetType: 'pallet', count: 1 })).status,
    ).toBe(400);
    for (const count of [0, -3, 2.5]) {
      expect(
        (await call('/api/v1/crates/vendor-returns', 'POST', { vendorId: 'v-1', assetType: 'crate', count })).status,
      ).toBe(400);
    }
  });
});
