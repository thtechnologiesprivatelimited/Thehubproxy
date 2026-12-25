import type { ApiClient } from '../../core/api/client';
import { round3 } from '../../core/util/number';

export const GRADINGS_ENDPOINT = '/api/v1/gradings';

export interface GradingPayload {
  stockInId: string;
  // decimal grade quantities are STRINGS to match the backend's dec fields.
  gradeA: string;
  gradeB: string;
  reject: string;
  videoMediaId?: string;
}

/** Thrown by buildGradingPayload; `code` is the i18n key for the message. */
export class GradingValidationError extends Error {
  constructor(
    public readonly code: 'enterValidAmount' | 'gradesMustSumToInspected' | 'rejectNeedsVideo',
  ) {
    super(code);
    this.name = 'GradingValidationError';
  }
}

/**
 * gradeA + gradeB + reject, at the scale the warehouse actually weighs to.
 *
 * THREE decimals, not two. The backend stores NUMERIC(14,3) and rounds to 3;
 * rounding to 2 here discarded the third digit a scale reads, so a 47.125 kg
 * receipt could never be made to balance against a server that had all of it.
 */
export function gradingSum(gradeA: number, gradeB: number, reject: number): number {
  return round3(gradeA + gradeB + reject);
}

/**
 * The three grades must account for the whole inspected quantity — EXACTLY.
 *
 * This used to allow ±0.01 while the server required exact equality. The badge
 * went green, the grader tapped save, and the server refused with "grade
 * quantities must sum to the inspected 100.5 (got 100.49)" — a message about a
 * discrepancy the screen had just told them was fine. That is the single most
 * likely reason grading "stopped working".
 *
 * Both sides now round to 3 and compare exactly, so what the screen says and
 * what the server accepts cannot diverge.
 */
export function isBalanced(sum: number, expected: number): boolean {
  return round3(sum) === round3(expected);
}

/**
 * Builds the POST /gradings body, enforcing — client-side, for instant mandi
 * feedback — the same field rules the server also checks:
 *  - all three grades are finite and non-negative            → 'enterValidAmount'
 *  - A + B + reject equals the inspected qty (FR-GRD-01)      → 'gradesMustSumToInspected'
 *  - any reject quantity requires a video proof (FR-GRD-03)   → 'rejectNeedsVideo'
 */
export function buildGradingPayload(input: {
  stockInId: string;
  gradeA: number | null;
  gradeB: number | null;
  reject: number | null;
  expected: number;
  videoMediaId?: string | null;
}): GradingPayload {
  const { gradeA, gradeB, reject } = input;
  if (
    gradeA === null ||
    gradeB === null ||
    reject === null ||
    !Number.isFinite(gradeA) ||
    !Number.isFinite(gradeB) ||
    !Number.isFinite(reject) ||
    gradeA < 0 ||
    gradeB < 0 ||
    reject < 0
  ) {
    throw new GradingValidationError('enterValidAmount');
  }
  if (!isBalanced(gradingSum(gradeA, gradeB, reject), input.expected)) {
    throw new GradingValidationError('gradesMustSumToInspected');
  }
  if (reject > 0 && !input.videoMediaId) {
    throw new GradingValidationError('rejectNeedsVideo');
  }
  return {
    stockInId: input.stockInId,
    gradeA: String(gradeA),
    gradeB: String(gradeB),
    reject: String(reject),
    ...(input.videoMediaId ? { videoMediaId: input.videoMediaId } : {}),
  };
}

export type SubmitGradingResult = { status: 'created' } | { status: 'rejected'; message: string };

/**
 * Grading needs the video uploaded first, so it is an online action (no
 * outbox): POST and surface any server message verbatim.
 */
export async function submitGrading(
  api: ApiClient,
  payload: GradingPayload,
): Promise<SubmitGradingResult> {
  const res = await api.send(GRADINGS_ENDPOINT, { method: 'POST', body: payload });
  if (res.ok) return { status: 'created' };
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
