import type { ChannelsResponse, DispatchesResponse, TripResponse } from '../contracts';
import { dispatchLineCount, dispatchLines } from '../../../features/dispatch/tripLines';
import { handleMockRequest, resetMockState } from '../mockServer';
import { todayISO } from '../../util/date';

const DATE = todayISO();

async function call(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) {
  const res = await handleMockRequest(path, method, body);
  if (!res) throw new Error(`Mock did not handle ${method} ${path}`);
  return res;
}

function receivingLine(
  dispatchLineId: string,
  accepted: number,
  rejected = 0,
  notSent = 0,
  reason?: string,
  notSentReason?: string,
) {
  return {
    dispatchLineId,
    acceptedQty: accepted,
    gateRejectedQty: rejected,
    notSentQty: notSent,
    ...(reason ? { gateReasonCode: reason } : {}),
    ...(notSentReason ? { notSentReasonCode: notSentReason } : {}),
  };
}

beforeEach(() => {
  resetMockState();
});

describe('mock channels (real backend shape)', () => {
  it('serves channels with ids and the full wire shape', async () => {
    const data = (await call('/api/v1/channels')).data as ChannelsResponse;
    expect(data.channels).toHaveLength(2);
    expect(data.channels[0]).toEqual({
      id: 'ch-1',
      name: 'Zepto',
      code: 'ZEP',
      idScheme: 'EAN13',
      adapterKey: 'zepto',
      activeFormatVersion: 1,
      status: 'active',
    });
  });
});

describe('mock dispatch trips', () => {
  it('seeds one confirmed dispatch for the canned driver with 2 stores / 3 lines', async () => {
    const data = (await call(`/api/v1/dispatches?date=${DATE}`)).data as DispatchesResponse;
    expect(data.dispatches).toHaveLength(1);
    const [dispatch] = data.dispatches;
    expect(dispatch.driverUserId).toBe('u-driver-1');
    expect(dispatch.status).toBe('confirmed');
    expect(dispatch.vehicleNumber).toBeTruthy();
    // The live backend sends a line count here; the mock sends the lines, so
    // the offline snapshot has something to show. Both shapes are legal.
    expect(dispatchLineCount(dispatch)).toBe(3);
    const lines = dispatchLines(dispatch);
    expect(lines).toHaveLength(3);
    // Every line carries a storeId (the real backend should add this too).
    expect(lines.every((line) => typeof line.storeId === 'string')).toBe(true);
    expect(new Set(lines.map((line) => line.storeId)).size).toBe(2);
  });

  it('serves the trip payload for a dispatch', async () => {
    const trip = (await call('/api/v1/dispatches/d-1/trip')).data as TripResponse;
    expect(trip.vehicleNumber).toBe('KA-05-AB-1234');
    expect(trip.status).toBe('confirmed');
    expect(trip.lines.map((line) => line.id)).toEqual(['dl-1', 'dl-2', 'dl-3']);
  });
});

describe('mock receiving', () => {
  it('rejects a line whose parts do not sum to the dispatched qty, naming the total', async () => {
    const res = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-1',
      acknowledgmentRef: 'ACK-1',
      lines: [receivingLine('dl-1', 30, 5, 0, 'quality'), receivingLine('dl-2', 60)],
    });
    expect(res.status).toBe(400);
    expect(res.error).toBe('Accepted + gate-rejected + not-sent must sum to 40 kg (got 35 kg)');
  });

  it('requires a gate reason when gateRejectedQty > 0', async () => {
    const res = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-1',
      acknowledgmentRef: 'ACK-1',
      lines: [receivingLine('dl-1', 35, 5), receivingLine('dl-2', 60)],
    });
    expect(res.status).toBe(400);
    expect(res.error).toContain('gateReasonCode');
  });

  it('creates the receiving, marks lines received and reports the RTV note', async () => {
    const res = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-1',
      acknowledgmentRef: 'ACK-1',
      lines: [receivingLine('dl-1', 35, 5, 0, 'quality'), receivingLine('dl-2', 55, 0, 5, undefined, 'quality')],
    });
    expect(res.status).toBe(201);
    expect(res.data).toEqual({ receivingId: expect.any(String), rtvNoteCreated: true });

    const trip = (await call('/api/v1/dispatches/d-1/trip')).data as TripResponse;
    expect(trip.lines.filter((line) => line.received).map((line) => line.id)).toEqual([
      'dl-1',
      'dl-2',
    ]);
  });

  it('does not create an RTV note without gate rejections, and blocks double receiving', async () => {
    const first = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-2',
      acknowledgmentRef: 'ACK-2',
      lines: [receivingLine('dl-3', 18)],
    });
    expect(first.status).toBe(201);
    expect((first.data as { rtvNoteCreated: boolean }).rtvNoteCreated).toBe(false);

    const again = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-2',
      acknowledgmentRef: 'ACK-3',
      lines: [receivingLine('dl-3', 18)],
    });
    expect(again.status).toBe(409);
  });

  it('rejects lines that do not belong to the given store', async () => {
    const res = await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-2',
      acknowledgmentRef: 'ACK-1',
      lines: [receivingLine('dl-1', 40)],
    });
    expect(res.status).toBe(400);
  });
});

describe('mock RTV notes (later damage return)', () => {
  it('creates a return within the dispatched qty', async () => {
    const res = await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 3, reasonCode: 'damaged' }],
    });
    expect(res.status).toBe(201);
  });

  it('409s an over-return, naming dispatched and already-returned amounts', async () => {
    await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 30, reasonCode: 'damaged' }],
    });
    const res = await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 15, reasonCode: 'damaged' }],
    });
    expect(res.status).toBe(409);
    expect(res.error).toBe(
      'Cannot return 15 kg of Tomato: dispatched 40 kg, already returned 30 kg',
    );
  });

  it('counts gate rejections from the receiving as already returned', async () => {
    await call('/api/v1/dispatches/d-1/receivings', 'POST', {
      storeId: 'st-1',
      acknowledgmentRef: 'ACK-1',
      lines: [receivingLine('dl-1', 30, 10, 0, 'quality'), receivingLine('dl-2', 60)],
    });
    const res = await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 31, reasonCode: 'damaged' }],
    });
    expect(res.status).toBe(409);
    expect(res.error).toContain('already returned 10 kg');
  });

  it('requires a reason and a positive qty', async () => {
    const noReason = await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 3 }],
    });
    expect(noReason.status).toBe(400);

    const zeroQty = await call('/api/v1/dispatches/d-1/rtv-notes', 'POST', {
      storeId: 'st-1',
      lines: [{ dispatchLineId: 'dl-1', qty: 0, reasonCode: 'damaged' }],
    });
    expect(zeroQty.status).toBe(400);
  });
});

describe('mock crate store returns', () => {
  it('decrements the outstanding balance and 409s beyond it, naming the balance', async () => {
    // ST-01 starts with 10 crates outstanding.
    const first = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'crate',
      count: 4,
    });
    expect(first.status).toBe(201);

    const over = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'crate',
      count: 7,
    });
    expect(over.status).toBe(409);
    expect(over.error).toBe('Only 6 crate(s) outstanding for this store');
  });

  it('tracks insulated boxes separately', async () => {
    const over = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'insulated_box',
      count: 5,
    });
    expect(over.status).toBe(409);
    expect(over.error).toBe('Only 4 insulated box(es) outstanding for this store');

    const ok = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'insulated_box',
      count: 4,
    });
    expect(ok.status).toBe(201);
  });

  it('validates asset type and count', async () => {
    const badAsset = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'pallet',
      count: 1,
    });
    expect(badAsset.status).toBe(400);

    const badCount = await call('/api/v1/crates/store-returns', 'POST', {
      storeId: 'st-1',
      assetType: 'crate',
      count: 1.5,
    });
    expect(badCount.status).toBe(400);
  });
});
