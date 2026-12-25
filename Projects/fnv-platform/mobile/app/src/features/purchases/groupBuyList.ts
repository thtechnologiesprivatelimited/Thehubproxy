import type { ProgressRow } from '../../core/api/contracts';
import { qtyOf } from '../../core/util/number';

/**
 * One product on the buying list, with a line per unit it is bought in.
 *
 * The server returns one row per (item, unit) — ADR 0007 rev 2, because a
 * marketplace ordering by the piece and another by the kilo are two different
 * buys of one product. On the phone that arrived as two rows both called
 * "Banana", which reads as a duplicate and had the buyer wondering which one
 * they had already done. Worse, the list keyed rows on itemId alone, so those
 * two rows shared a React key.
 *
 * So the product is one entry, and its units live inside it.
 */
export type BuyGroup = {
  itemId: string;
  /** Set when this entry is a declared product group rather than one item. */
  buyGroup?: string;
  nameEn: string;
  nameHi: string;
  /** One per unit this item is bought in, in the order the server sent them. */
  units: ProgressRow[];
  /** True when nothing is left to buy in ANY of its units. */
  done: boolean;
};

/**
 * Groups the buying list by product, keeping the screen's ordering rule:
 * anything still to buy floats above what is finished, stable within each side
 * so the order a buyer memorised does not reshuffle under them.
 *
 * There is deliberately NO total across units. Three pieces plus two kilos is
 * five of nothing; a single figure there would look precise and mean nothing,
 * which is the same reason the purchase plan refuses to total its unmapped
 * rows. The units are shown separately or not at all.
 */
export function groupBuyList(rows: ProgressRow[]): BuyGroup[] {
  const byItem = new Map<string, BuyGroup>();
  for (const r of rows) {
    // A declared product group is one entry however many SKUs it covers. The
    // server has already summed its figures per unit; keying on the group name
    // keeps those units together under one card, exactly as an item's own units
    // are kept together.
    const key = r.buyGroup || r.itemId;
    const g = byItem.get(key);
    if (g) {
      g.units.push(r);
      g.done = g.done && qtyOf(r.remaining) <= 0;
    } else {
      byItem.set(key, {
        itemId: r.itemId,
        ...(r.buyGroup ? { buyGroup: r.buyGroup } : {}),
        nameEn: r.nameEn,
        nameHi: r.nameHi,
        units: [r],
        done: qtyOf(r.remaining) <= 0,
      });
    }
  }
  const all = [...byItem.values()];
  return [...all.filter((g) => !g.done), ...all.filter((g) => g.done)];
}

/**
 * A group needs opening only when there is more than one unit to choose
 * between. A single-unit product — which is most of them — goes straight to the
 * purchase form on tap, exactly as it always did: making the buyer open a
 * drawer to reveal one line would be ceremony charged to every item on the list
 * so that a handful could be right.
 */
export function needsExpanding(g: BuyGroup): boolean {
  return g.units.length > 1;
}

/** "3 piece · 2 kg" — what is still to buy, per unit, never summed. */
export function remainingSummary(g: BuyGroup): string {
  return g.units
    .filter((u) => qtyOf(u.remaining) > 0)
    .map((u) => `${u.remaining} ${u.baseUom}`)
    .join(' · ');
}

/**
 * The category of a grouped buy line.
 *
 * Read from the first unit rather than stored on the group: an item's two buy
 * lines (kg and piece) are the same item and cannot disagree about it. Falls
 * back to '' on an older server that does not send one, which the filter reads
 * as "uncategorised" rather than dropping the row.
 */
export function categoryOf(g: { units: { category?: string }[] }): string {
  return g.units[0]?.category ?? '';
}
