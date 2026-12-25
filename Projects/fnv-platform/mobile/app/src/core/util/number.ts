/** Parses user-typed decimal text; null when not a finite number > 0. */
export function parsePositive(text: string): number | null {
  const value = Number(text.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Parses user-typed decimal text; null when not a finite number >= 0 (empty counts as 0). */
export function parseNonNegative(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Rounds to 2 decimals (money / kg amounts). */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** ₹ formatting with Indian digit grouping when the runtime supports it. */
export function formatINR(amount: number): string {
  try {
    return `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  } catch {
    return `₹${amount}`;
  }
}

/**
 * Coerces a wire quantity to a number. The live backend serialises decimals as
 * STRINGS to keep full precision, while the mock sends numbers — so any
 * arithmetic or comparison on a quantity must go through this. `+` on two
 * decimal strings concatenates, and `"0" === 0` is false, which silently turns
 * a perfect match into a flagged deviation.
 */
export function qtyOf(value: number | string | null | undefined): number {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Rounds to 3 decimals — the scale the backend stores quantities at
 * (dec.Qty = Round(3)), i.e. grams. Rounding a weight to 2 silently discards
 * the third digit a warehouse scale actually reads.
 */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
