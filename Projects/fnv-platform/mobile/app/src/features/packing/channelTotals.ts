import type { WorkOrder } from '../../core/api/contracts';
import { qtyOf } from '../../core/util/number';
import { isOpenForPacking, isPackedOrBeyond } from './lineStatus';

export interface ChannelTotal {
  channel: string;
  target: number;
  packed: number;
}

/**
 * The day's packing work, split by marketplace.
 *
 * A packer can be assigned to more than one channel (packer_channels), and the
 * list then mixes Blinkit and Flipkart lines with nothing saying which is which
 * or how much of each is left.
 *
 * Cancelled lines are excluded: they are not work, and counting them would
 * inflate a target nobody is expected to hit — the packer would end the day
 * looking short against a figure that was never real.
 */
export function channelTotals(
  orders: ReadonlyArray<Pick<WorkOrder, 'lines'>>,
  unassignedLabel: string,
): ChannelTotal[] {
  const by = new Map<string, ChannelTotal>();
  for (const o of orders) {
    for (const l of o.lines) {
      if (!isOpenForPacking(l.status) && !isPackedOrBeyond(l.status)) continue;
      const channel = l.channelName ?? unassignedLabel;
      const cur = by.get(channel) ?? { channel, target: 0, packed: 0 };
      cur.target += qtyOf(l.targetQty);
      cur.packed += qtyOf(l.packedQty);
      by.set(channel, cur);
    }
  }
  return [...by.values()].sort((a, b) => a.channel.localeCompare(b.channel));
}

/**
 * Only worth showing when there is a choice to make. One chip reading
 * "Blinkit" is a control that cannot do anything, and a total that repeats the
 * only number already on screen is noise.
 */
export function shouldOfferChannelFilter(totals: ReadonlyArray<ChannelTotal>): boolean {
  return totals.length > 1;
}

/** The orders a channel selection should show. null means every channel. */
export function filterByChannel<T extends Pick<WorkOrder, 'lines'>>(
  orders: readonly T[],
  channel: string | null,
): T[] {
  if (channel === null) return [...orders];
  return orders
    .map((o) => ({ ...o, lines: o.lines.filter((l) => (l.channelName ?? '') === channel) }))
    .filter((o) => o.lines.length > 0);
}
