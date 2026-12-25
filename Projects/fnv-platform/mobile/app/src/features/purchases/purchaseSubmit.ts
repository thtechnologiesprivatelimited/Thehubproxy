import type { ApiClient } from '../../core/api/client';
import type {
  CreatePurchaseResponse,
  PurchaseDeviation,
  RateStatus,
  RequiresConfirmationBody,
} from '../../core/api/contracts';
import type { OutboxStore } from '../../core/outbox/types';
import { round2 } from '../../core/util/number';

export const PURCHASES_ENDPOINT = '/api/v1/purchases';

export type PaymentMode = 'cash' | 'upi' | 'bank';

export interface PurchaseLineDraft {
  itemId: string;
  /**
   * Set when the buyer bought a product covering several SKUs — ten kilos of
   * baby potato, not six of the 300 gm pack and four of the 500 gm. The server
   * splits it across the members by what each still needs, so everything
   * downstream still sees ordinary per-item lines.
   */
  buyGroup?: string;
  qty: number;
  rate: number;
  rateStatus: RateStatus;
  cratesTaken: number;
  /**
   * Request #3: the unit the quantity was ENTERED in — 'crate' when the buyer
   * counted crates, otherwise the item's own unit. The server converts crates
   * to the base unit using the item's crate weight; the rate is always per base
   * unit, because that is what the vendor quotes.
   */
  uom?: string;
  /**
   * Base units per one `uom` — what the server multiplies `qty` by before it
   * prices the line (pur/entries.go). Absent or 1 means the quantity is already
   * in the unit the rate is quoted in.
   *
   * It has to live on the line because `qty` is in the BUY unit while `rate` is
   * per BASE unit, and multiplying them directly is how the basket came to
   * offer "Pay full now · ₹12,960" for a purchase the server booked at ₹2,268.
   */
  baseFactor?: number;
  /** Set on resubmit after the server flags the line with deviations. */
  confirmed?: boolean;
}

/** The owner's pay-at-purchase choice, made after the lines are entered. */
export type PaymentChoice =
  | { kind: 'full'; mode: PaymentMode; reference: string }
  | { kind: 'partial'; amount: number; mode: PaymentMode; reference: string }
  | { kind: 'credit' };

/** Wire line: decimal qty/rate are STRINGS to match the backend's dec fields. */
export interface PurchaseWireLine {
  itemId: string;
  buyGroup?: string;
  qty: string;
  rate: string;
  rateStatus: RateStatus;
  cratesTaken: number;
  uom?: string;
  confirmed?: boolean;
}

export interface PurchasePayload {
  vendorId: string;
  fulfilmentDate: string;
  lines: PurchaseWireLine[];
  payment?: {
    kind: 'full' | 'partial';
    amount?: string;
    mode: PaymentMode;
    reference: string;
  };
}

/** Thrown by buildPurchasePayload; `code` is the i18n key for the message. */
export class PaymentValidationError extends Error {
  constructor(public readonly code: 'enterValidAmount' | 'amountExceedsTotal') {
    super(code);
    this.name = 'PaymentValidationError';
  }
}

/** What one line costs: quantity converted into the unit the rate is quoted in. */
export function lineAmount(line: Pick<PurchaseLineDraft, 'qty' | 'rate' | 'baseFactor'>): number {
  const factor = Number.isFinite(line.baseFactor) ? (line.baseFactor as number) : 1;
  return round2(line.qty * factor * line.rate);
}

/**
 * The basket total the buyer is asked to pay.
 *
 * Mirrors the server exactly (pur/entries.go: qty × factor, then × rate). It
 * used to be `qty * rate` with no conversion, so a line entered in a unit the
 * rate is not quoted in was out by the whole factor — a 216-piece mango buy at
 * ₹60/kg offered ₹12,960 against the ₹2,268 the server actually booked, and the
 * two only disagreed visibly AFTER the cash had been handed over.
 */
export function linesTotal(
  lines: ReadonlyArray<Pick<PurchaseLineDraft, 'qty' | 'rate' | 'baseFactor'>>,
): number {
  return round2(lines.reduce((sum, line) => sum + lineAmount(line), 0));
}

/**
 * Assembles the one-shot POST /purchases body:
 * - full   → payment {kind:'full', mode, reference} (no amount — server uses the total)
 * - partial → validates 0 < amount ≤ lines total, then includes it
 * - credit → no payment field at all (pure khata)
 */
export function buildPurchasePayload(input: {
  vendorId: string;
  fulfilmentDate: string;
  lines: PurchaseLineDraft[];
  payment: PaymentChoice;
}): PurchasePayload {
  const base: PurchasePayload = {
    vendorId: input.vendorId,
    fulfilmentDate: input.fulfilmentDate,
    lines: input.lines.map((line) => ({
      itemId: line.itemId,
      // Sent only for a grouped product; the server then splits the quantity
      // and ignores itemId, which stays populated so the phone can still show
      // and edit the line offline.
      ...(line.buyGroup ? { buyGroup: line.buyGroup } : {}),
      qty: String(line.qty),
      rate: String(line.rate),
      rateStatus: line.rateStatus,
      cratesTaken: line.cratesTaken,
      // Only sent when the buyer counted crates; omitted otherwise so the
      // server keeps using the item's own unit.
      ...(line.uom ? { uom: line.uom } : {}),
      ...(line.confirmed ? { confirmed: true } : {}),
    })),
  };
  const choice = input.payment;
  if (choice.kind === 'credit') {
    return base;
  }
  if (choice.kind === 'full') {
    return { ...base, payment: { kind: 'full', mode: choice.mode, reference: choice.reference } };
  }
  if (!Number.isFinite(choice.amount) || choice.amount <= 0) {
    throw new PaymentValidationError('enterValidAmount');
  }
  if (choice.amount > linesTotal(input.lines)) {
    throw new PaymentValidationError('amountExceedsTotal');
  }
  return {
    ...base,
    payment: { kind: 'partial', amount: String(choice.amount), mode: choice.mode, reference: choice.reference },
  };
}

/**
 * Builds the resubmit lines after a 422 requiresConfirmation: only the lines
 * the server flagged get confirmed:true; the rest are sent unchanged. `line`
 * values in the 422 body are 1-based positions in the submitted array.
 */
export function markConfirmedLines<T extends { confirmed?: boolean }>(
  lines: T[],
  flagged: ReadonlyArray<PurchaseDeviation | number>,
): T[] {
  const flaggedLineNumbers = new Set(
    flagged.map((entry) => (typeof entry === 'number' ? entry : entry.line)),
  );
  return lines.map((line, index) =>
    flaggedLineNumbers.has(index + 1) ? { ...line, confirmed: true } : { ...line },
  );
}

export type SubmitPurchaseResult =
  | { status: 'created'; response: CreatePurchaseResponse }
  | { status: 'requiresConfirmation'; flagged: PurchaseDeviation[] }
  | { status: 'queued'; opId: string }
  | { status: 'rejected'; message: string };

/**
 * Offline-first submit: try the POST directly; on a NETWORK failure (send()
 * only rejects when offline — HTTP errors resolve) enqueue the exact request
 * into the outbox so SyncEngine.drain() replays it verbatim later.
 */
export async function submitPurchase(
  api: ApiClient,
  outbox: OutboxStore,
  payload: PurchasePayload,
): Promise<SubmitPurchaseResult> {
  let res;
  try {
    res = await api.send<CreatePurchaseResponse>(PURCHASES_ENDPOINT, {
      method: 'POST',
      body: payload,
    });
  } catch {
    const op = await outbox.enqueue({
      endpoint: PURCHASES_ENDPOINT,
      method: 'POST',
      payload,
      entityKind: 'purchase',
    });
    return { status: 'queued', opId: op.opId };
  }

  if (res.ok) {
    return { status: 'created', response: res.data as CreatePurchaseResponse };
  }
  if (res.status === 422) {
    const body = res.data as Partial<RequiresConfirmationBody> | undefined;
    if (body?.requiresConfirmation && Array.isArray(body.lines)) {
      return { status: 'requiresConfirmation', flagged: body.lines };
    }
  }
  return { status: 'rejected', message: res.error ?? `HTTP ${res.status}` };
}
