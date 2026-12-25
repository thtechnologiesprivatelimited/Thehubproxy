import type { ApiClient } from '../../core/api/client';
import type { CreateRtvNoteResponse } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';

/** POST target for a damage/RTV note against a confirmed dispatch. */
export function rtvNoteEndpoint(dispatchId: string): string {
  return `/api/v1/dispatches/${dispatchId}/rtv-notes`;
}

export interface RtvLineDraft {
  dispatchLineId: string;
  qty: number;
  reasonCode: string;
  /** media_assets id of a wastage video uploaded first (FR-RTV-05). */
  videoMediaId?: string;
}

export interface RtvNoteDraft {
  storeId: string;
  lines: RtvLineDraft[];
}

export type SubmitRtvResult =
  | { status: 'created'; response: CreateRtvNoteResponse }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Record a damage/RTV return. Online it POSTs and returns 'created'; on a
 * network failure (not an API rejection) it enqueues the exact request into
 * the outbox for SyncEngine.drain() to replay, mirroring submitReceiving so a
 * driver at a store with no signal never loses a return. A 4xx (over-return,
 * missing reason) is actionable and surfaces verbatim as 'rejected'.
 *
 * Quantities go on the wire as STRINGS to match the backend's dec fields —
 * sending a bare number fails the decode (the field is `Qty string`).
 */
export async function submitRtvNote(
  api: ApiClient,
  outbox: OutboxStore,
  dispatchId: string,
  draft: RtvNoteDraft,
): Promise<SubmitRtvResult> {
  const endpoint = rtvNoteEndpoint(dispatchId);
  const body = {
    storeId: draft.storeId,
    lines: draft.lines.map((l) => ({
      dispatchLineId: l.dispatchLineId,
      qty: String(l.qty),
      reasonCode: l.reasonCode,
      ...(l.videoMediaId ? { videoMediaId: l.videoMediaId } : {}),
    })),
  };
  let res;
  try {
    res = await api.send<CreateRtvNoteResponse>(endpoint, { method: 'POST', body });
  } catch {
    const op = await outbox.enqueue({
      endpoint,
      method: 'POST',
      payload: body,
      entityKind: 'rtv_note',
    });
    return { status: 'queued', opId: op.opId };
  }
  if (res.ok) return { status: 'created', response: res.data as CreateRtvNoteResponse };
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
