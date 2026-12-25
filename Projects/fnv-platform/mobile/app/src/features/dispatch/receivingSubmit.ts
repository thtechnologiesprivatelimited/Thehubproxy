import type { ApiClient } from '../../core/api/client';
import type { CreateReceivingResponse, GateReasonCode } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';
import { round2 } from '../../core/util/number';

export function receivingEndpoint(dispatchId: string): string {
  return `/api/v1/dispatches/${dispatchId}/receivings`;
}

export interface ReceivingLinePayload {
  dispatchLineId: string;
  acceptedQty: number;
  gateRejectedQty: number;
  /** Required by the server when gateRejectedQty > 0. */
  gateReasonCode?: GateReasonCode;
  notSentQty: number;
  /** Required by the server when notSentQty > 0 (FR-RTV-13). */
  notSentReasonCode?: GateReasonCode;
}

export interface ReceivingPayload {
  storeId: string;
  acknowledgmentRef: string;
  lines: ReceivingLinePayload[];
  /**
   * Request #9: proof of delivery — a photo the driver took at the door, and
   * what they saw. Both optional; most deliveries need neither. The media id
   * comes from the trip-scoped upload, not the general evidence route (see
   * media/deliveryproof.go for why).
   */
  proofMediaId?: string;
  driverNote?: string;
}

/** A payload line paired with the dispatched qty it must account for. */
export interface ReceivingLineDraft extends ReceivingLinePayload {
  dispatchedQty: number;
}

/** accepted + gateRejected + notSent, rounded like the server rounds. */
export function receivingLineSum(
  line: Pick<ReceivingLinePayload, 'acceptedQty' | 'gateRejectedQty' | 'notSentQty'>,
): number {
  return round2(line.acceptedQty + line.gateRejectedQty + line.notSentQty);
}

/** True when the three parts equal the dispatched qty (±0.01 float slack). */
export function receivingLineBalanced(
  line: Pick<ReceivingLinePayload, 'acceptedQty' | 'gateRejectedQty' | 'notSentQty'>,
  dispatchedQty: number,
): boolean {
  return Math.abs(receivingLineSum(line) - dispatchedQty) <= 0.01;
}

/** `code` doubles as the i18n key for the error message. */
export type ReceivingValidationError =
  | { code: 'sumMustEqual'; dispatchLineId: string }
  | { code: 'gateReasonRequired'; dispatchLineId: string }
  | { code: 'notSentReasonRequired'; dispatchLineId: string };

/**
 * Mirrors the server rules for POST /dispatches/{id}/receivings lines:
 * accepted + gateRejected + notSent must equal the dispatched qty, and a
 * gate reason is required whenever gateRejectedQty > 0. Returns the first
 * violation, or null when the draft is submittable.
 */
export function validateReceivingLines(
  lines: ReadonlyArray<ReceivingLineDraft>,
): ReceivingValidationError | null {
  for (const line of lines) {
    if (!receivingLineBalanced(line, line.dispatchedQty)) {
      return { code: 'sumMustEqual', dispatchLineId: line.dispatchLineId };
    }
    if (line.gateRejectedQty > 0 && !line.gateReasonCode) {
      return { code: 'gateReasonRequired', dispatchLineId: line.dispatchLineId };
    }
    if (line.notSentQty > 0 && !line.notSentReasonCode) {
      return { code: 'notSentReasonRequired', dispatchLineId: line.dispatchLineId };
    }
  }
  return null;
}

export type SubmitReceivingResult =
  | { status: 'created'; response: CreateReceivingResponse }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Offline-first submit (same pattern as purchases/packing): try the POST
 * directly; on a NETWORK failure (send() only rejects when offline — HTTP
 * errors resolve) enqueue the exact request into the outbox so
 * SyncEngine.drain() replays it verbatim later. HTTP 400s (sum mismatch,
 * missing gate reason) are actionable and surface verbatim as 'rejected'.
 */
export async function submitReceiving(
  api: ApiClient,
  outbox: OutboxStore,
  dispatchId: string,
  payload: ReceivingPayload,
): Promise<SubmitReceivingResult> {
  const endpoint = receivingEndpoint(dispatchId);
  // Wire body: decimal quantities as STRINGS to match the backend's dec fields.
  const body = {
    storeId: payload.storeId,
    acknowledgmentRef: payload.acknowledgmentRef,
    ...(payload.proofMediaId ? { proofMediaId: payload.proofMediaId } : {}),
    ...(payload.driverNote ? { driverNote: payload.driverNote } : {}),
    lines: payload.lines.map((l) => ({
      dispatchLineId: l.dispatchLineId,
      acceptedQty: String(l.acceptedQty),
      gateRejectedQty: String(l.gateRejectedQty),
      notSentQty: String(l.notSentQty),
      ...(l.gateReasonCode ? { gateReasonCode: l.gateReasonCode } : {}),
      ...(l.notSentReasonCode ? { notSentReasonCode: l.notSentReasonCode } : {}),
    })),
  };
  let res;
  try {
    res = await api.send<CreateReceivingResponse>(endpoint, { method: 'POST', body });
  } catch {
    const op = await outbox.enqueue({
      endpoint,
      method: 'POST',
      payload: body,
      entityKind: 'receiving',
    });
    return { status: 'queued', opId: op.opId };
  }

  if (res.ok) {
    return { status: 'created', response: res.data as CreateReceivingResponse };
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
