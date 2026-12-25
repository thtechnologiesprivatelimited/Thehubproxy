import type { WorkOrderLine } from '../../core/api/contracts';
import { qtyOf, round3 } from '../../core/util/number';

/**
 * Just the fields pack maths needs. Both a per-store WorkOrderLine and a
 * compiled PackArticle carry them, so the helpers work on either.
 */
export type PackDims = Pick<WorkOrderLine, 'packQty' | 'kgPerPack' | 'uomMode' | 'baseUom'>;

/**
 * How the packing screens read a quantity in PACKS.
 *
 * A store never orders "21.995 kg of French Beans" — it orders 83 packs of a
 * 265 g SKU. The kilogram figure is the ledger's business; the packer works in
 * packs. So every quantity shown on the packing list and detail is divided by
 * the size of one pack, and labelled with that size.
 *
 * The pack size comes, in order of authority, from:
 *   1. the channel link's pack_qty (packQty) — the marketplace SKU's own pack,
 *      the same number buying and billing use;
 *   2. kgPerPack, derived from the item's UOM conversion label ("3Units(350g)")
 *      for a count-ordered item that has no link pack size;
 * and is 1 (i.e. show the base unit as-is) when neither exists.
 */

/** Base units (kg or pieces) in one ordered pack; 1 when the item is not packed. */
export function packBaseFactor(line: PackDims): number {
  const pq = line.packQty != null ? Number(line.packQty) : NaN;
  if (Number.isFinite(pq) && pq > 0) return pq;
  if (line.uomMode === 'pack' && line.kgPerPack != null && Number(line.kgPerPack) > 0) {
    return Number(line.kgPerPack);
  }
  return 1;
}

/** True when the line should read in packs rather than the item's base unit. */
export function isPackView(line: PackDims): boolean {
  const pq = line.packQty != null ? Number(line.packQty) : NaN;
  if (Number.isFinite(pq) && pq > 0) return true;
  return line.uomMode === 'pack' && line.kgPerPack != null && Number(line.kgPerPack) > 0;
}

/**
 * A human pack size: "265 g" for a 0.265 kg pack, "1 kg" for a whole kilo,
 * "2 piece" for a two-piece pack. Empty when the item is not packed, so callers
 * can omit the "× size" suffix entirely.
 */
export function packSizeLabel(line: PackDims): string {
  if (!isPackView(line)) return '';
  const f = packBaseFactor(line);
  const base = line.baseUom ?? 'kg';
  if (base === 'kg' || base === 'gram') {
    if (f < 1) return `${Math.round(f * 1000)} g`;
    return `${round3(f)} kg`;
  }
  return `${round3(f)} ${base}`;
}

/** A quantity converted to whole-ish packs for display (kept to 3dp for safety). */
export function toPacks(qty: number | string | null | undefined, line: PackDims): number {
  return round3(qtyOf(qty) / packBaseFactor(line));
}
