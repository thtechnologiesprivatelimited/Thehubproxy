import { ApiClient } from '../../../core/api/client';
import { InMemoryOutboxStore } from '../../../core/outbox/InMemoryOutboxStore';
import {
  buildPurchasePayload,
  lineAmount,
  linesTotal,
  markConfirmedLines,
  PaymentValidationError,
  PURCHASES_ENDPOINT,
  submitPurchase,
  type PurchaseLineDraft,
} from '../purchaseSubmit';

const LINES: PurchaseLineDraft[] = [
  { itemId: 'i-1', qty: 100, rate: 18, rateStatus: 'final', cratesTaken: 4 },
  { itemId: 'i-2', qty: 50, rate: 22, rateStatus: 'provisional', cratesTaken: 2 },
  { itemId: 'i-3', qty: 10, rate: 90, rateStatus: 'final', cratesTaken: 0 },
];
// Total: 100*18 + 50*22 + 10*90 = 3800.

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

describe('linesTotal', () => {
  it('sums qty × rate across lines', () => {
    expect(linesTotal(LINES)).toBe(3800);
  });

  /**
   * The case that was live and that no fixture here could express: qty is in
   * the BUY unit while rate is per BASE unit. The real buy-list line is
   * "Dasheri Mango — 216 piece" with a piece→kg conversion of 0.175, entered at
   * ₹60/kg. The server books 216 × 0.175 × 60 = ₹2,268; the basket used to
   * offer "Pay full now · ₹12,960" — 5.71× — at the moment the buyer decides
   * how much cash to hand a vendor, and the two only disagreed after saving.
   */
  it('converts the quantity into the unit the rate is quoted in', () => {
    const line: PurchaseLineDraft = {
      itemId: 'i-mango', qty: 216, rate: 60, rateStatus: 'final', cratesTaken: 0,
      uom: 'piece', baseFactor: 0.175,
    };
    expect(lineAmount(line)).toBe(2268);
    expect(linesTotal([line])).toBe(2268);
  });

  it('leaves the quantity alone when there is no conversion, as the server does', () => {
    // factorFor() returns null for a unit the item cannot convert, and
    // pur/entries.go likewise skips the conversion — so the money must too.
    const line: PurchaseLineDraft = {
      itemId: 'i-x', qty: 12, rate: 40, rateStatus: 'final', cratesTaken: 0, baseFactor: 1,
    };
    expect(lineAmount(line)).toBe(480);
  });

  it('treats a missing factor as 1 rather than collapsing the total to zero', () => {
    // A line drafted before this field existed, or restored from the outbox.
    const line: PurchaseLineDraft = {
      itemId: 'i-y', qty: 5, rate: 30, rateStatus: 'final', cratesTaken: 0,
    };
    expect(lineAmount(line)).toBe(150);
  });

  it('mixes converted and unconverted lines in one basket', () => {
    const mixed: PurchaseLineDraft[] = [
      { itemId: 'a', qty: 216, rate: 60, rateStatus: 'final', cratesTaken: 0, baseFactor: 0.175 },
      { itemId: 'b', qty: 10, rate: 90, rateStatus: 'final', cratesTaken: 0 },
    ];
    expect(linesTotal(mixed)).toBe(3168);
  });
});

describe('markConfirmedLines (422 resubmit builder)', () => {
  it('marks only the flagged lines confirmed (line numbers are 1-based)', () => {
    const flagged = [{ line: 2, deviations: ['Rate ₹22 deviates 40% from 7-day average ₹15'] }];
    const result = markConfirmedLines(LINES, flagged);

    expect(result[0].confirmed).toBeUndefined();
    expect(result[1].confirmed).toBe(true);
    expect(result[2].confirmed).toBeUndefined();
    // Everything else is untouched.
    expect(result[1]).toEqual({ ...LINES[1], confirmed: true });
  });

  it('handles multiple flagged lines and does not mutate the input', () => {
    const input = LINES.map((line) => ({ ...line }));
    const result = markConfirmedLines(input, [
      { line: 1, deviations: ['a'] },
      { line: 3, deviations: ['b'] },
    ]);

    expect(result.map((l) => l.confirmed)).toEqual([true, undefined, true]);
    expect(input.every((l) => l.confirmed === undefined)).toBe(true);
  });
});

describe('buildPurchasePayload (payment payload builder)', () => {
  const base = { vendorId: 'v-1', fulfilmentDate: '2026-07-15', lines: LINES };

  // Request #3: a crate-counted line must carry uom:'crate', because that flag
  // is the only thing that tells the server to multiply by the crate weight.
  // Dropping it silently books 3 kg where the buyer meant 3 crates.
  it("crate lines carry uom:'crate'; ordinary lines carry no uom at all", () => {
    const payload = buildPurchasePayload({
      ...base,
      lines: [
        { ...LINES[0], uom: 'crate' },
        { ...LINES[1] },
      ],
      payment: { kind: 'credit' },
    });
    expect(payload.lines[0].uom).toBe('crate');
    expect(payload.lines[1]).not.toHaveProperty('uom');
  });

  it('full: payment kind full with mode + reference and NO amount', () => {
    const payload = buildPurchasePayload({
      ...base,
      payment: { kind: 'full', mode: 'upi', reference: 'UPI-123' },
    });
    expect(payload.payment).toEqual({ kind: 'full', mode: 'upi', reference: 'UPI-123' });
    expect(payload.payment).not.toHaveProperty('amount');
  });

  it('partial: includes a valid amount ≤ total', () => {
    const payload = buildPurchasePayload({
      ...base,
      payment: { kind: 'partial', amount: 2000, mode: 'cash', reference: '' },
    });
    expect(payload.payment).toEqual({ kind: 'partial', amount: '2000', mode: 'cash', reference: '' });
  });

  it('partial: rejects an amount greater than the lines total', () => {
    expect(() =>
      buildPurchasePayload({
        ...base,
        payment: { kind: 'partial', amount: 3800.01, mode: 'cash', reference: '' },
      }),
    ).toThrow(PaymentValidationError);
    try {
      buildPurchasePayload({
        ...base,
        payment: { kind: 'partial', amount: 5000, mode: 'cash', reference: '' },
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as PaymentValidationError).code).toBe('amountExceedsTotal');
    }
  });

  it('partial: rejects zero, negative and non-numeric amounts', () => {
    for (const amount of [0, -5, Number.NaN]) {
      try {
        buildPurchasePayload({
          ...base,
          payment: { kind: 'partial', amount, mode: 'cash', reference: '' },
        });
        throw new Error('should have thrown');
      } catch (e) {
        expect((e as PaymentValidationError).code).toBe('enterValidAmount');
      }
    }
  });

  it('partial: accepts amount exactly equal to the total', () => {
    const payload = buildPurchasePayload({
      ...base,
      payment: { kind: 'partial', amount: 3800, mode: 'bank', reference: 'NEFT-9' },
    });
    expect(payload.payment?.amount).toBe('3800');
  });

  it('credit: omits the payment field entirely', () => {
    const payload = buildPurchasePayload({ ...base, payment: { kind: 'credit' } });
    expect(payload).not.toHaveProperty('payment');
    expect(payload.vendorId).toBe('v-1');
    expect(payload.lines).toHaveLength(3);
  });
});

describe('submitPurchase', () => {
  const payload = buildPurchasePayload({
    vendorId: 'v-1',
    fulfilmentDate: '2026-07-15',
    lines: LINES,
    payment: { kind: 'credit' },
  });

  it('offline fallback: a network error enqueues the exact request into the outbox', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const store = new InMemoryOutboxStore();

    const result = await submitPurchase(makeApi(fetchMock), store, payload);

    expect(result.status).toBe('queued');
    const ops = await store.all();
    expect(ops).toHaveLength(1);
    expect(ops[0].endpoint).toBe(PURCHASES_ENDPOINT);
    expect(ops[0].method).toBe('POST');
    expect(ops[0].state).toBe('queued');
    expect(ops[0].payload).toEqual(payload);
    if (result.status === 'queued') {
      expect(result.opId).toBe(ops[0].opId);
    }
  });

  it('created: returns the 201 body and enqueues nothing', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { id: 'p-9', total: 3800, paymentStatus: 'credit' }));
    const store = new InMemoryOutboxStore();

    const result = await submitPurchase(makeApi(fetchMock), store, payload);

    expect(result).toEqual({
      status: 'created',
      response: { id: 'p-9', total: 3800, paymentStatus: 'credit' },
    });
    expect(await store.all()).toHaveLength(0);
  });

  it('422 requiresConfirmation: surfaces flagged lines and enqueues nothing', async () => {
    const flagged = [{ line: 2, deviations: ['Rate deviates 40% from average'] }];
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(422, { requiresConfirmation: true, lines: flagged }));
    const store = new InMemoryOutboxStore();

    const result = await submitPurchase(makeApi(fetchMock), store, payload);

    expect(result).toEqual({ status: 'requiresConfirmation', flagged });
    expect(await store.all()).toHaveLength(0);
  });

  it('other HTTP errors: rejected with the server message, nothing queued', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(400, { error: 'Unknown vendor' }));
    const store = new InMemoryOutboxStore();

    const result = await submitPurchase(makeApi(fetchMock), store, payload);

    expect(result).toEqual({ status: 'rejected', message: 'Unknown vendor' });
    expect(await store.all()).toHaveLength(0);
  });
});
