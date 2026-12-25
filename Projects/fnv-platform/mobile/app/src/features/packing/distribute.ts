import type { WorkOrderLine } from '../../core/api/contracts';
import { qtyOf, round3 } from '../../core/util/number';

/**
 * The packer packs a compiled ARTICLE (an item on a channel at one pack size)
 * in one go — the whole quantity across every store that ordered it. But
 * Segregation and Dispatch split delivery by store, and they read the per-store
 * work-order lines. So one recorded quantity has to be fanned back out across
 * those store lines. The packer never sees this; it just feeds segregation a
 * sensible starting point that the supervisor confirms/rebalances later.
 *
 * Everything here is in the item's BASE unit (kg or pieces) — the same unit the
 * work-order lines' targets are in — not packs.
 */
export interface LinePacking {
  lineId: string;
  input: number;
  good: number;
  waste: number;
  short: number;
  packs: number;
}

export interface ArticleTotals {
  input: number;
  good: number;
  waste: number;
  short: number;
  packs: number;
}

/**
 * Split an article's packing across its store lines.
 *
 * Rule: fill stores in a stable order, each up to what it still needs
 * (target − already packed); a shortage therefore lands on the last store(s),
 * which the supervisor can move in Segregation. Any input beyond the total still
 * needed (an over-pack) is added to the last line so nothing is lost.
 *
 * Within each store's share, GOOD is allocated first, then WASTAGE, then
 * SHORTAGE — so each line's input === good + waste + short exactly (the server
 * enforces that per line), and the parts sum back to the article totals.
 */
export function distributePacking(lines: WorkOrderLine[], totals: ArticleTotals): LinePacking[] {
  const ordered = [...lines].sort(
    (a, b) => (a.storeCode ?? '').localeCompare(b.storeCode ?? '') || a.id.localeCompare(b.id),
  );
  if (ordered.length === 0) return [];

  // What each store still needs, in base units.
  const need = ordered.map((l) => Math.max(0, round3(qtyOf(l.targetQty) - qtyOf(l.packedQty))));

  // Hand out the input across the stores, each capped at its need.
  const inAlloc = new Array(ordered.length).fill(0);
  let inputLeft = round3(totals.input);
  for (let i = 0; i < ordered.length; i++) {
    const give = Math.min(inputLeft, need[i]);
    inAlloc[i] = round3(give);
    inputLeft = round3(inputLeft - give);
  }
  // An over-pack (more than the day needed) rides on the last line.
  if (inputLeft > 0) inAlloc[ordered.length - 1] = round3(inAlloc[ordered.length - 1] + inputLeft);

  // Split each store's input into good → waste → short, drawing from the pools.
  let goodLeft = round3(totals.good);
  let wasteLeft = round3(totals.waste);
  const out: LinePacking[] = [];
  const goodPer: number[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const inp = inAlloc[i];
    if (inp <= 0) {
      goodPer.push(0);
      continue;
    }
    const g = round3(Math.min(goodLeft, inp));
    goodLeft = round3(goodLeft - g);
    const w = round3(Math.min(wasteLeft, round3(inp - g)));
    wasteLeft = round3(wasteLeft - w);
    const s = round3(inp - g - w); // remainder → exact per-line balance
    goodPer.push(g);
    out.push({ lineId: ordered[i].id, input: inp, good: g, waste: w, short: s, packs: 0 });
  }

  // Packs produced (a label count) split in proportion to good, last non-empty
  // line absorbing the rounding so the parts sum to the total packs.
  const totalGood = goodPer.reduce((a, b) => a + b, 0);
  if (totals.packs > 0 && out.length > 0) {
    let packsLeft = Math.round(totals.packs);
    for (let k = 0; k < out.length; k++) {
      const gi = out[k].good;
      if (k === out.length - 1 || totalGood <= 0) {
        out[k].packs = packsLeft;
      } else {
        const p = Math.round((totals.packs * gi) / totalGood);
        out[k].packs = p;
        packsLeft -= p;
      }
    }
    // Guard against a negative remainder from rounding.
    if (out[out.length - 1].packs < 0) out[out.length - 1].packs = 0;
  }

  return out;
}
