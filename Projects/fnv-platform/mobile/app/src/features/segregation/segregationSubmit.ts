import { parseNonNegative } from '../../core/util/number';

/** Thrown by buildLineConfirm; `code` is the i18n key for the message. */
export class SegregationValidationError extends Error {
  constructor(public readonly code: 'enterValidAmount') {
    super(code);
    this.name = 'SegregationValidationError';
  }
}

/**
 * PATCH /segregation/lines/{id} body:
 *  - confirm at the packed qty → empty body (adjustText === null)
 *  - adjust to an explicit qty → { confirmedQty }, which must parse to a
 *    non-negative number (SEG-04). A blank or invalid entry throws.
 */
export function buildLineConfirm(adjustText: string | null): { confirmedQty?: string } {
  if (adjustText === null) return {};
  const qty = parseNonNegative(adjustText);
  if (qty === null || adjustText.trim() === '') {
    throw new SegregationValidationError('enterValidAmount');
  }
  return { confirmedQty: String(qty) };
}

/**
 * POST /segregation/stores/{id}/complete body: always carries the date; an
 * override after a 409 on still-pending lines (SEG-05) adds the reason verbatim.
 */
export function buildStoreComplete(date: string, overrideReason?: string): Record<string, unknown> {
  return { date, ...(overrideReason ? { overrideReason } : {}) };
}
