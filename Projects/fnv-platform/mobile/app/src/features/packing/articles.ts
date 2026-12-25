import type { PackGrade, WorkOrder, WorkOrderLine, WorkOrderLineStatus } from '../../core/api/contracts';
import { qtyOf } from '../../core/util/number';
import { isPackedOrBeyond } from './lineStatus';

/**
 * One packing ARTICLE: an item on one channel at one pack size, compiled across
 * every store that ordered it. The packer asked to see the day's work by channel
 * and article — "Blinkit · French Beans 265 g · 83 packs" — not one row per
 * store, because packing is a batch and the store split happens later in
 * segregation. The store detail is kept underneath (`lines`) so recording still
 * writes the real per-store work-order lines the segregation step depends on.
 */
export interface PackArticle {
  key: string;
  channelName: string | null;
  itemId: string;
  nameEn: string;
  nameHi: string;
  grade: PackGrade;
  category?: string;
  baseUom?: string;
  packQty?: string | null;
  channelCode?: string | null;
  uomMode: WorkOrderLine['uomMode'];
  kgPerPack: string | null;
  unitsPerPack: number | null;
  packLabel?: string;
  catchWeight?: boolean;
  nominalPackWeight?: string | null;
  weightVariancePct?: string | null;
  prepNotes?: string;
  /** Summed across the stores in this article, in the item's base unit. */
  targetQty: number;
  packedQty: number;
  /** How many stores this article compiles. */
  storeCount: number;
  /** The per-store work-order lines behind this article. */
  lines: WorkOrderLine[];
  /** Roll-up status: packed only when every store line is packed or beyond. */
  status: WorkOrderLineStatus;
}

function rollUpStatus(lines: WorkOrderLine[]): WorkOrderLineStatus {
  if (lines.length > 0 && lines.every((l) => isPackedOrBeyond(l.status))) return 'packed';
  if (lines.some((l) => l.status === 'in_progress' || isPackedOrBeyond(l.status))) return 'in_progress';
  return 'assigned';
}

/**
 * Compile a day's work orders into channel-articles. Cancelled lines are left
 * out (they are not work to do), matching the channel totals. A representative
 * line supplies the item/pack fields — every line in a group shares them by
 * construction, since the group key includes item, channel, grade and pack size.
 */
export function buildArticles(orders: WorkOrder[], unassignedLabel: string): PackArticle[] {
  const byKey = new Map<string, PackArticle>();
  const order: string[] = [];
  for (const o of orders) {
    for (const l of o.lines) {
      if (l.status === 'cancelled') continue;
      const channelName = l.channelName ?? null;
      const key = [channelName ?? unassignedLabel, l.itemId, l.grade, l.packQty ?? ''].join('||');
      let art = byKey.get(key);
      if (!art) {
        art = {
          key,
          channelName,
          itemId: l.itemId,
          nameEn: l.nameEn,
          nameHi: l.nameHi,
          grade: l.grade,
          category: l.category,
          baseUom: l.baseUom,
          packQty: l.packQty,
          channelCode: l.channelCode,
          uomMode: l.uomMode,
          kgPerPack: l.kgPerPack,
          unitsPerPack: l.unitsPerPack,
          packLabel: l.packLabel,
          catchWeight: l.catchWeight,
          nominalPackWeight: l.nominalPackWeight,
          weightVariancePct: l.weightVariancePct,
          prepNotes: l.prepNotes,
          targetQty: 0,
          packedQty: 0,
          storeCount: 0,
          lines: [],
          status: 'assigned',
        };
        byKey.set(key, art);
        order.push(key);
      }
      art.targetQty += qtyOf(l.targetQty);
      art.packedQty += qtyOf(l.packedQty);
      art.lines.push(l);
    }
  }
  const out: PackArticle[] = [];
  for (const key of order) {
    const art = byKey.get(key)!;
    art.storeCount = new Set(art.lines.map((l) => l.storeCode ?? '—')).size;
    art.status = rollUpStatus(art.lines);
    out.push(art);
  }
  out.sort(
    (a, b) =>
      (a.channelName ?? '').localeCompare(b.channelName ?? '') ||
      a.nameEn.localeCompare(b.nameEn),
  );
  return out;
}
