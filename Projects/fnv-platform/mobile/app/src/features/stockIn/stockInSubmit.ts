export const STOCK_INS_ENDPOINT = '/api/v1/stock-ins';

/** Weigh by full crates (gross − tare) or enter a direct loose net weight. */
export type WeighMode = 'crates' | 'loose';

/** Thrown by buildStockInPayload; `code` is the i18n key for the message. */
export class StockInValidationError extends Error {
  constructor(public readonly code: 'enterValidAmount') {
    super(code);
    this.name = 'StockInValidationError';
  }
}

export interface StockInPayload {
  fulfilmentDate: string;
  vendorId: string;
  purchaseLineId: string;
  itemId: string;
  // decimal fields are STRINGS to match the backend's dec fields.
  rate: string;
  grossQty?: string;
  crateCount?: number;
  /**
   * Total weight of the empties on the scale. Sent whenever the operator
   * adjusts it away from count × standard tare — crates are not all the same
   * weight, and the server holds only one tare per asset type, so a mixed load
   * cannot be described by a count alone. Omitted when the default is
   * untouched, so the server keeps applying its own tare.
   */
  tareQty?: string;
  netQty?: string;
}

function positive(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0;
}

/**
 * Builds the POST /stock-ins body from either weigh mode:
 *  - crates → grossQty (tare deducted server-side) + crateCount
 *  - loose  → netQty directly
 * The rate and the chosen quantity must be positive numbers, else
 * 'enterValidAmount'. The two-call create→confirm flow stays in the screen.
 */
export function buildStockInPayload(input: {
  fulfilmentDate: string;
  vendorId: string;
  purchaseLineId: string;
  itemId: string;
  weighMode: WeighMode;
  rate: number | null;
  grossQty?: number | null;
  crateCount?: number;
  tareQty?: number | null;
  netQty?: number | null;
}): StockInPayload {
  if (!positive(input.rate)) {
    throw new StockInValidationError('enterValidAmount');
  }
  const base = {
    fulfilmentDate: input.fulfilmentDate,
    vendorId: input.vendorId,
    purchaseLineId: input.purchaseLineId,
    itemId: input.itemId,
    rate: String(input.rate),
  };
  if (input.weighMode === 'crates') {
    if (!positive(input.grossQty)) {
      throw new StockInValidationError('enterValidAmount');
    }
    const tare = input.tareQty;
    // 0 is a legitimate tare (nothing under the produce), so test for a number
    // rather than truthiness — `!tare` would silently drop it.
    const hasTare = tare !== null && tare !== undefined && Number.isFinite(tare) && tare >= 0;
    if (hasTare && (input.grossQty as number) - (tare as number) <= 0) {
      throw new StockInValidationError('enterValidAmount');
    }
    return {
      ...base,
      grossQty: String(input.grossQty),
      crateCount: input.crateCount ?? 0,
      ...(hasTare ? { tareQty: String(tare) } : {}),
    };
  }
  if (!positive(input.netQty)) {
    throw new StockInValidationError('enterValidAmount');
  }
  return { ...base, netQty: String(input.netQty) };
}
