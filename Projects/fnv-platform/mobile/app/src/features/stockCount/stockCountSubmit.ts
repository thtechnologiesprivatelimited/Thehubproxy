import type { ApiClient } from '../../core/api/client';
import type { StockCountResponse } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';
import { round2 } from '../../core/util/number';

export const STOCK_COUNTS_ENDPOINT = '/api/v1/stock/counts';

/** The three grades a physical count can be booked against. */
export type CountGrade = 'A' | 'B' | 'U';

export interface StockCountPayload {
  itemId: string;
  grade: CountGrade;
  /** Decimal string, matching the backend contract (systemQty/variance are strings too). */
  countedQty: string;
  reason: string;
}

/** Thrown by buildStockCountPayload; `code` is the i18n key for the message. */
export class StockCountValidationError extends Error {
  constructor(public readonly code: 'reasonRequired' | 'enterValidCount') {
    super(code);
    this.name = 'StockCountValidationError';
  }
}

/**
 * Variance = counted − system, rounded like every other kg amount in the app.
 * Negative means shrinkage (less on the shelf than the system believes).
 */
export function computeVariance(systemQty: number, countedQty: number): number {
  return round2(countedQty - systemQty);
}

/**
 * Assembles the POST /stock/counts body:
 * - reason must be non-blank (trimmed) → throws 'reasonRequired'
 * - countedQty must be finite and ≥ 0 → throws 'enterValidCount'
 * countedQty is serialized to a string to match the decimal-string contract.
 */
export function buildStockCountPayload(input: {
  itemId: string;
  grade: CountGrade;
  countedQty: number;
  reason: string;
}): StockCountPayload {
  const reason = input.reason.trim();
  if (!reason) {
    throw new StockCountValidationError('reasonRequired');
  }
  if (!Number.isFinite(input.countedQty) || input.countedQty < 0) {
    throw new StockCountValidationError('enterValidCount');
  }
  return {
    itemId: input.itemId,
    grade: input.grade,
    countedQty: String(input.countedQty),
    reason,
  };
}

export type SubmitStockCountResult =
  | { status: 'created'; response: StockCountResponse }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Offline-first submit: try the POST directly; on a NETWORK failure (send()
 * only rejects when offline — HTTP errors resolve) enqueue the exact request
 * into the outbox so SyncEngine.drain() replays it verbatim later.
 */
export async function submitStockCount(
  api: ApiClient,
  outbox: OutboxStore,
  payload: StockCountPayload,
): Promise<SubmitStockCountResult> {
  let res;
  try {
    res = await api.send<StockCountResponse>(STOCK_COUNTS_ENDPOINT, {
      method: 'POST',
      body: payload,
    });
  } catch {
    const op = await outbox.enqueue({
      endpoint: STOCK_COUNTS_ENDPOINT,
      method: 'POST',
      payload,
      entityKind: 'stockCount',
    });
    return { status: 'queued', opId: op.opId };
  }

  if (res.ok) {
    return { status: 'created', response: res.data as StockCountResponse };
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
