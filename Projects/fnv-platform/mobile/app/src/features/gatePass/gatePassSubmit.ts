import { qtyOf } from '../../core/util/number';

/**
 * What the gatekeeper is about to send, and whether it makes sense.
 *
 * Pure, and separate from the screen, because these are the rules that decide
 * whether stock is right — not layout. The server enforces all of them again;
 * doing it here as well is what stops a gatekeeper filling in a form at a busy
 * gate and being told no after they have moved on to the next pallet.
 *
 * The tolerance question is settled the same way the server settles it: exact.
 * The grading screen's ±0.01 client-side tolerance against an exact server
 * check is why that screen shows a green badge and then refuses to save, and
 * repeating the mistake here would repeat the symptom.
 */
export type GatePassDraft = {
  receivedQty: string;
  damagedQty: string;
  crateCount: string;
  issueKind: string;
  remarks: string;
};

export const EMPTY_DRAFT: GatePassDraft = {
  receivedQty: '',
  damagedQty: '',
  crateCount: '',
  issueKind: '',
  remarks: '',
};

/** The problems a gatekeeper can report. Mirrors the server's list exactly. */
export const ISSUE_KINDS = [
  { value: 'shortage', label: 'Short' },
  { value: 'excess', label: 'Extra' },
  { value: 'damaged', label: 'Damaged' },
  { value: 'wrong_item', label: 'Wrong item' },
  { value: 'quality', label: 'Poor quality' },
  { value: 'other', label: 'Something else' },
] as const;

export class GatePassValidationError extends Error {}

/**
 * Turns the form into the multipart fields the server wants.
 *
 * Throws rather than returning null so a caller cannot accidentally submit a
 * draft it forgot to check — the message is what the gatekeeper reads.
 */
export function buildGatePassFields(draft: GatePassDraft): Record<string, string> {
  const received = draft.receivedQty.trim();
  if (received === '') {
    throw new GatePassValidationError('Enter how much actually arrived.');
  }
  const receivedN = qtyOf(received);
  if (!Number.isFinite(receivedN) || receivedN < 0) {
    throw new GatePassValidationError('The received quantity must be a number, and not negative.');
  }

  const damaged = draft.damagedQty.trim();
  const damagedN = damaged === '' ? 0 : qtyOf(damaged);
  if (damaged !== '' && (!Number.isFinite(damagedN) || damagedN < 0)) {
    throw new GatePassValidationError('The damaged quantity must be a number, and not negative.');
  }
  // The damaged amount is PART of what arrived, not on top of it. Getting this
  // backwards would put more into stock than turned up.
  if (damagedN > receivedN) {
    throw new GatePassValidationError(
      'More was marked damaged than arrived. The damaged amount is part of what came, not extra.',
    );
  }

  const fields: Record<string, string> = { receivedQty: received };
  if (damaged !== '') fields.damagedQty = damaged;
  if (draft.crateCount.trim() !== '') fields.crateCount = draft.crateCount.trim();
  if (draft.issueKind !== '') fields.issueKind = draft.issueKind;
  if (draft.remarks.trim() !== '') fields.remarks = draft.remarks.trim();
  return fields;
}

/** How much will actually enter stock: what arrived, less what is unusable. */
export function goodQty(draft: GatePassDraft): number {
  const received = qtyOf(draft.receivedQty || '0');
  const damaged = qtyOf(draft.damagedQty || '0');
  if (!Number.isFinite(received) || !Number.isFinite(damaged)) return 0;
  return Math.max(0, received - damaged);
}

/**
 * Whether this delivery disagrees with what was bought.
 *
 * Used only to warn on screen. The server decides for itself whether to raise a
 * ticket, so a gatekeeper who skips the dropdown still gets the shortage onto
 * the Admin's desk — this just tells them what is about to happen.
 */
export function willRaiseTicket(draft: GatePassDraft, expectedQty: string): boolean {
  if (draft.issueKind !== '') return true;
  if (qtyOf(draft.damagedQty || '0') > 0) return true;
  const received = qtyOf(draft.receivedQty || '');
  if (!Number.isFinite(received) || draft.receivedQty.trim() === '') return false;
  return received !== qtyOf(expectedQty);
}
