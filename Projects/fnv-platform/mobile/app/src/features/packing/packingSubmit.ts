import type { ApiClient } from '../../core/api/client';
import type { PackingResultResponse } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';

export function packingEndpoint(lineId: string): string {
  return `/api/v1/work-order-lines/${lineId}/packing`;
}

export interface PackingPayload {
  inputQty: number;
  goodQty: number;
  packsProduced: number;
  wastageQty: number;
  shortageQty: number;
  /** Required by the server when wastageQty or shortageQty > 0. */
  reasonCode?: string;
  /** Distinct reason for the shortage (FR-PCK-05); reasonCode covers wastage. */
  shortageReasonCode?: string;
  /** Optional photo/video evidence for the wastage/shortage (media asset id). */
  mediaId?: string;
}

export type SubmitPackingResult =
  | { status: 'created'; response: PackingResultResponse }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Offline-first submit (same pattern as purchases): try the POST directly;
 * on a NETWORK failure (send() only rejects when offline — HTTP errors
 * resolve) enqueue the exact request into the outbox so SyncEngine.drain()
 * replays it verbatim later. HTTP 400s (sum mismatch, missing reason) are
 * actionable and surface verbatim as 'rejected'.
 */
export async function submitPacking(
  api: ApiClient,
  outbox: OutboxStore,
  lineId: string,
  payload: PackingPayload,
): Promise<SubmitPackingResult> {
  const endpoint = packingEndpoint(lineId);
  // Wire body: decimal quantities as STRINGS to match the backend's dec fields
  // (packsProduced stays an integer count).
  const body = {
    inputQty: String(payload.inputQty),
    goodQty: String(payload.goodQty),
    packsProduced: payload.packsProduced,
    wastageQty: String(payload.wastageQty),
    shortageQty: String(payload.shortageQty),
    ...(payload.reasonCode ? { reasonCode: payload.reasonCode } : {}),
    ...(payload.shortageReasonCode ? { shortageReasonCode: payload.shortageReasonCode } : {}),
    ...(payload.mediaId ? { mediaId: payload.mediaId } : {}),
  };
  let res;
  try {
    res = await api.send<PackingResultResponse>(endpoint, { method: 'POST', body });
  } catch {
    const op = await outbox.enqueue({
      endpoint,
      method: 'POST',
      payload: body,
      entityKind: 'packing',
    });
    return { status: 'queued', opId: op.opId };
  }

  if (res.ok) {
    return { status: 'created', response: res.data as PackingResultResponse };
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
