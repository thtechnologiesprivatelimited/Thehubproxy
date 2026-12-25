import { round2 } from '../../core/util/number';

/**
 * Rate and total are two views of one number.
 *
 * At the mandi the figure agreed out loud is almost always the TOTAL — "that
 * lot, six hundred rupees" — while the system stores a per-unit rate. Making
 * the buyer divide in their head at 5am is how a wrong rate gets typed, so the
 * form takes either and derives the other.
 *
 * Both work on the quantity in the unit the RATE is quoted in — the item's base
 * unit — because that is what the server prices against (pur/entries.go).
 */

/** What the whole line costs at this rate. */
export function totalFromRate(baseQty: number, rate: number): number {
  return round2(baseQty * rate);
}

/**
 * The per-base-unit rate implied by a total.
 *
 * Returns null when the quantity cannot carry a rate, rather than Infinity or
 * NaN: dividing by a zero or missing quantity is a question with no answer, and
 * a silent Infinity would reach the payload as a price.
 */
export function rateFromTotal(baseQty: number, total: number): number | null {
  if (!Number.isFinite(baseQty) || baseQty <= 0) return null;
  if (!Number.isFinite(total) || total < 0) return null;
  return round2(total / baseQty);
}

/**
 * True when the rounded rate cannot reproduce the total the buyer typed.
 *
 * The stored rate is NUMERIC(12,2), so ₹1000 over 37.8 kg becomes ₹26.46/kg and
 * books as ₹1000.19. Nineteen paise is nothing on one line and everything to a
 * vendor's khata balance six weeks later, so the screen shows the gap rather
 * than quietly booking a different number from the one that was agreed.
 */
export function totalIsRounded(baseQty: number, rate: number, typedTotal: number): boolean {
  if (!Number.isFinite(baseQty) || baseQty <= 0) return false;
  return Math.abs(totalFromRate(baseQty, rate) - typedTotal) >= 0.01;
}
