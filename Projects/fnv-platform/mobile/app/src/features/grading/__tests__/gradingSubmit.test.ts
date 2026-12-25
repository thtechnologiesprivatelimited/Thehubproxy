import { ApiClient } from '../../../core/api/client';
import {
  buildGradingPayload,
  GRADINGS_ENDPOINT,
  GradingValidationError,
  gradingSum,
  isBalanced,
  submitGrading,
} from '../gradingSubmit';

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

describe('gradingSum / isBalanced', () => {
  // THREE decimals, matching NUMERIC(14,3) on the server. These used to assert
  // two, which threw away the third digit a warehouse scale reads — so a
  // 47.125 kg receipt could never be made to balance against a server that had
  // all of it.
  it('sums at the scale the warehouse weighs to', () => {
    expect(gradingSum(60, 30, 10)).toBe(100);
    expect(gradingSum(33.333, 0, 0)).toBe(33.333);
    expect(gradingSum(47.125, 0, 0)).toBe(47.125);
  });

  // EXACT, matching the server. This test used to assert a ±0.01 tolerance
  // against a server that requires exact equality — so the screen showed a
  // green "balanced" badge and the save was then refused, which is the single
  // most likely reason grading "stopped working".
  it('balances only when it balances', () => {
    expect(isBalanced(100, 100)).toBe(true);
    expect(isBalanced(47.125, 47.125)).toBe(true);
    expect(isBalanced(99.995, 100)).toBe(false);
    expect(isBalanced(99.99, 100)).toBe(false);
    expect(isBalanced(99.9, 100)).toBe(false);
  });
});

describe('buildGradingPayload', () => {
  const base = { stockInId: 'si-1', expected: 100 };

  it('builds a balanced payload with no reject and no video', () => {
    const payload = buildGradingPayload({ ...base, gradeA: 70, gradeB: 30, reject: 0 });
    expect(payload).toEqual({ stockInId: 'si-1', gradeA: '70', gradeB: '30', reject: '0' });
    expect(payload).not.toHaveProperty('videoMediaId');
  });

  it('includes videoMediaId when a reject is backed by a video (FR-GRD-03)', () => {
    const payload = buildGradingPayload({
      ...base,
      gradeA: 70,
      gradeB: 25,
      reject: 5,
      videoMediaId: 'm-9',
    });
    expect(payload.videoMediaId).toBe('m-9');
  });

  it('rejects an unbalanced split (FR-GRD-01)', () => {
    try {
      buildGradingPayload({ ...base, gradeA: 70, gradeB: 20, reject: 0 }); // 90 ≠ 100
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(GradingValidationError);
      expect((e as GradingValidationError).code).toBe('gradesMustSumToInspected');
    }
  });

  it('rejects a reject quantity with no video (FR-GRD-03)', () => {
    try {
      buildGradingPayload({ ...base, gradeA: 70, gradeB: 25, reject: 5 }); // sums to 100, no video
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GradingValidationError).code).toBe('rejectNeedsVideo');
    }
  });

  it('rejects null, negative and non-finite grades with enterValidAmount', () => {
    const bad: Array<{ gradeA: number | null; gradeB: number | null; reject: number | null }> = [
      { gradeA: null, gradeB: 30, reject: 0 },
      { gradeA: -1, gradeB: 30, reject: 71 },
      { gradeA: Number.NaN, gradeB: 30, reject: 0 },
    ];
    for (const g of bad) {
      try {
        buildGradingPayload({ ...base, ...g });
        throw new Error('should have thrown');
      } catch (e) {
        expect((e as GradingValidationError).code).toBe('enterValidAmount');
      }
    }
  });
});

describe('submitGrading', () => {
  const payload = { stockInId: 'si-1', gradeA: '70', gradeB: '30', reject: '0' };

  it('created: a 201 resolves to created and hits the gradings endpoint', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(201, { id: 'g-1' }));
    const res = await submitGrading(makeApi(fetchMock), payload);
    expect(res).toEqual({ status: 'created' });
    expect(String(fetchMock.mock.calls[0][0])).toContain(GRADINGS_ENDPOINT);
  });

  it('rejected: an HTTP error surfaces the server message', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(409, { error: 'gradings can only be corrected same-day' }));
    const res = await submitGrading(makeApi(fetchMock), payload);
    expect(res).toEqual({ status: 'rejected', message: 'gradings can only be corrected same-day' });
  });
});
