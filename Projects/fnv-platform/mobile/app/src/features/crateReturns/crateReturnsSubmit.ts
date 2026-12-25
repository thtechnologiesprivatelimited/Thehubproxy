import type { ApiClient } from '../../core/api/client';
import type { CrateAssetType, CreateVendorReturnResponse } from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';

export const CRATE_VENDOR_RETURNS_ENDPOINT = '/api/v1/crates/vendor-returns';
export const CRATE_STORE_RETURNS_ENDPOINT = '/api/v1/crates/store-returns';

export type ReturnParty = 'vendor' | 'store';

export interface CrateReturnDraft {
  party: ReturnParty;
  /** vendorId when party==='vendor', storeId when party==='store'. */
  partyId: string;
  assetType: CrateAssetType;
  count: number;
}

/** Thrown by buildCrateReturn; `code` is the i18n key for the message. */
export class CrateReturnValidationError extends Error {
  constructor(public readonly code: 'selectParty' | 'enterValidCount') {
    super(code);
    this.name = 'CrateReturnValidationError';
  }
}

export interface CrateReturnRequest {
  endpoint: string;
  payload: Record<string, unknown>;
  entityKind: string;
}

/**
 * Resolves a draft to its endpoint + body:
 *  - vendor → POST /crates/vendor-returns { vendorId, assetType, count }
 *  - store  → POST /crates/store-returns  { storeId,  assetType, count }
 * Crates are whole units, so count must be a positive integer.
 */
export function buildCrateReturn(draft: CrateReturnDraft): CrateReturnRequest {
  if (!draft.partyId) {
    throw new CrateReturnValidationError('selectParty');
  }
  if (!Number.isInteger(draft.count) || draft.count <= 0) {
    throw new CrateReturnValidationError('enterValidCount');
  }
  if (draft.party === 'vendor') {
    return {
      endpoint: CRATE_VENDOR_RETURNS_ENDPOINT,
      payload: { vendorId: draft.partyId, assetType: draft.assetType, count: draft.count },
      entityKind: 'crateVendorReturn',
    };
  }
  return {
    endpoint: CRATE_STORE_RETURNS_ENDPOINT,
    payload: { storeId: draft.partyId, assetType: draft.assetType, count: draft.count },
    entityKind: 'crateStoreReturn',
  };
}

export type SubmitCrateReturnResult =
  | { status: 'created'; response: CreateVendorReturnResponse }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Offline-first submit: try the POST; on a NETWORK failure (send() only rejects
 * when offline — HTTP errors resolve) enqueue the exact request so
 * SyncEngine.drain() replays it verbatim (Idempotency-Key = opId) later. A 409
 * (return beyond the outstanding balance, FR-CRT-05) resolves as 'rejected'
 * carrying the server's message verbatim.
 */
export async function submitCrateReturn(
  api: ApiClient,
  outbox: OutboxStore,
  req: CrateReturnRequest,
): Promise<SubmitCrateReturnResult> {
  let res;
  try {
    res = await api.send<CreateVendorReturnResponse>(req.endpoint, {
      method: 'POST',
      body: req.payload,
    });
  } catch {
    const op = await outbox.enqueue({
      endpoint: req.endpoint,
      method: 'POST',
      payload: req.payload,
      entityKind: req.entityKind,
    });
    return { status: 'queued', opId: op.opId };
  }

  if (res.ok) {
    return { status: 'created', response: res.data as CreateVendorReturnResponse };
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
