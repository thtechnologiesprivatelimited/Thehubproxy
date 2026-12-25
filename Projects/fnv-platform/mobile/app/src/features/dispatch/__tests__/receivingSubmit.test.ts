import { ApiClient } from '../../../core/api/client';
import type { TripLine } from '../../../core/api/contracts';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import {
  receivingEndpoint,
  receivingLineBalanced,
  receivingLineSum,
  submitReceiving,
  validateReceivingLines,
  type ReceivingLineDraft,
  type ReceivingPayload,
} from '../receivingSubmit';
import { groupTripLines } from '../tripLines';

const BALANCED: ReceivingLineDraft[] = [
  { dispatchLineId: 'dl-1', acceptedQty: 35, gateRejectedQty: 5, gateReasonCode: 'quality', notSentQty: 0, dispatchedQty: 40 },
  { dispatchLineId: 'dl-2', acceptedQty: 60, gateRejectedQty: 0, notSentQty: 0, dispatchedQty: 60 },
];

const PAYLOAD: ReceivingPayload = {
  storeId: 'st-1',
  acknowledgmentRef: 'ACK-77',
  lines: BALANCED.map(({ dispatchedQty: _qty, ...line }) => line),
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

describe('receiving sum validator', () => {
  it('sums the three parts with 2-decimal rounding', () => {
    expect(receivingLineSum({ acceptedQty: 0.1, gateRejectedQty: 0.2, notSentQty: 0 })).toBe(0.3);
    expect(receivingLineBalanced({ acceptedQty: 0.1, gateRejectedQty: 0.2, notSentQty: 0 }, 0.3)).toBe(true);
  });

  it('passes when every line balances and gate rejections carry a reason', () => {
    expect(validateReceivingLines(BALANCED)).toBeNull();
  });

  it('flags the first line whose parts do not sum to the dispatched qty', () => {
    const lines = [
      BALANCED[0],
      { ...BALANCED[1], acceptedQty: 50 }, // 50 + 0 + 0 ≠ 60
    ];
    expect(validateReceivingLines(lines)).toEqual({ code: 'sumMustEqual', dispatchLineId: 'dl-2' });
  });

  it('requires a gate reason when gateRejectedQty > 0', () => {
    const lines = [{ ...BALANCED[0], gateReasonCode: undefined }];
    expect(validateReceivingLines(lines)).toEqual({
      code: 'gateReasonRequired',
      dispatchLineId: 'dl-1',
    });
  });

  it('does not require a gate reason when nothing was rejected', () => {
    expect(validateReceivingLines([BALANCED[1]])).toBeNull();
  });
});

describe('groupTripLines', () => {
  const lines: TripLine[] = [
    { id: 'dl-1', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Tomato', nameHi: 'टमाटर', grade: 'A', qty: 40 },
    { id: 'dl-3', storeId: 'st-2', storeCode: 'ST-02', nameEn: 'Onion', nameHi: 'प्याज़', grade: 'B', qty: 18 },
    { id: 'dl-2', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Potato', nameHi: 'आलू', grade: 'A', qty: 60 },
  ];

  it('groups by storeId (first-seen order) and keeps the storeCode', () => {
    const groups = groupTripLines(lines);
    expect(groups.map((g) => g.storeKey)).toEqual(['st-1', 'st-2']);
    expect(groups[0].storeId).toBe('st-1');
    expect(groups[0].storeCode).toBe('ST-01');
    expect(groups[0].lines.map((l) => l.id)).toEqual(['dl-1', 'dl-2']);
    expect(groups[1].lines.map((l) => l.id)).toEqual(['dl-3']);
  });

  it('falls back to grouping by storeCode when storeId is absent', () => {
    const bare = lines.map(({ storeId: _id, ...line }) => line);
    const groups = groupTripLines(bare);
    expect(groups.map((g) => g.storeKey)).toEqual(['ST-01', 'ST-02']);
    expect(groups[0].storeId).toBeUndefined();
    expect(groups[0].lines).toHaveLength(2);
  });
});

describe('submitReceiving', () => {
  it('created: returns the 201 body with receivingId and rtvNoteCreated', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { receivingId: 'rcv-1', rtvNoteCreated: true }));
    const store = new InMemoryOutboxStore();

    const result = await submitReceiving(makeApi(fetchMock), store, 'd-1', PAYLOAD);

    expect(result).toEqual({
      status: 'created',
      response: { receivingId: 'rcv-1', rtvNoteCreated: true },
    });
    expect(await store.all()).toHaveLength(0);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.example.test/api/v1/dispatches/d-1/receivings',
    );
  });

  it('offline fallback: a network error enqueues the exact request', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const store = new InMemoryOutboxStore();

    const result = await submitReceiving(makeApi(fetchMock), store, 'd-1', PAYLOAD);

    expect(result.status).toBe('queued');
    const ops = await store.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe(receivingEndpoint('d-1'));
    expect(ops[0].method).toBe('POST');
    expect(ops[0].entityKind).toBe('receiving');
    expect(ops[0].state).toBe('queued');
    expect(ops[0].payload).toEqual({
      storeId: 'st-1',
      acknowledgmentRef: 'ACK-77',
      lines: [
        { dispatchLineId: 'dl-1', acceptedQty: '35', gateRejectedQty: '5', notSentQty: '0', gateReasonCode: 'quality' },
        { dispatchLineId: 'dl-2', acceptedQty: '60', gateRejectedQty: '0', notSentQty: '0' },
      ],
    });
    if (result.status === 'queued') {
      expect(result.opId).toBe(ops[0].opId);
    }
  });

  it('rejected: actionable 400s surface verbatim and enqueue nothing', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(400, {
          error: 'Accepted + gate-rejected + not-sent must sum to 40 kg (got 39 kg)',
        }),
      );
    const store = new InMemoryOutboxStore();

    const result = await submitReceiving(makeApi(fetchMock), store, 'd-1', PAYLOAD);

    expect(result).toEqual({
      status: 'rejected',
      message: 'Accepted + gate-rejected + not-sent must sum to 40 kg (got 39 kg)',
    });
    expect(await store.all()).toHaveLength(0);
  });
});
