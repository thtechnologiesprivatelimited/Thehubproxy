import type { WorkOrder, WorkOrderLine, WorkOrderLineStatus } from '../../../core/api/contracts';
import { channelTotals, filterByChannel, shouldOfferChannelFilter } from '../channelTotals';

const line = (
  over: Partial<WorkOrderLine> & { status?: WorkOrderLineStatus },
): WorkOrderLine => ({
  id: Math.random().toString(36).slice(2),
  itemId: 'i',
  nameEn: 'Item',
  nameHi: '',
  grade: 'A',
  targetQty: 0,
  packCount: null,
  storeCode: 'ST',
  status: 'assigned',
  packedQty: 0,
  uomMode: 'kg',
  kgPerPack: null,
  unitsPerPack: null,
  ...over,
});

const order = (...lines: WorkOrderLine[]): Pick<WorkOrder, 'lines'> => ({ lines });

/**
 * No day in the preview database has work spanning two channels, so this
 * cannot be demonstrated on real data — which is exactly why the arithmetic is
 * pinned here rather than left to a screenshot.
 */
describe('channelTotals', () => {
  it('splits the day by marketplace and totals each', () => {
    const totals = channelTotals(
      [
        order(
          line({ channelName: 'Blinkit', targetQty: 53, packedQty: 10 }),
          line({ channelName: 'Flipkart', targetQty: 20, packedQty: 20, status: 'segregated' }),
        ),
        order(line({ channelName: 'Blinkit', targetQty: 7, packedQty: 0 })),
      ],
      'No channel',
    );
    expect(totals).toEqual([
      { channel: 'Blinkit', target: 60, packed: 10 },
      { channel: 'Flipkart', target: 20, packed: 20 },
    ]);
  });

  it('counts a finished line, so the day total does not shrink as work completes', () => {
    // packed/target must read 20/20 at the end, not 0/0 — a total that melts
    // away as lines finish tells the packer nothing about the day.
    const totals = channelTotals(
      [order(line({ channelName: 'Flipkart', targetQty: 20, packedQty: 20, status: 'segregated' }))],
      'No channel',
    );
    expect(totals).toEqual([{ channel: 'Flipkart', target: 20, packed: 20 }]);
  });

  it('excludes cancelled lines from the target', () => {
    // Counting them would leave the packer short against a figure that was
    // never real work.
    const totals = channelTotals(
      [
        order(
          line({ channelName: 'Blinkit', targetQty: 10 }),
          line({ channelName: 'Blinkit', targetQty: 99, status: 'cancelled' }),
        ),
      ],
      'No channel',
    );
    expect(totals).toEqual([{ channel: 'Blinkit', target: 10, packed: 0 }]);
  });

  it('labels lines with no channel rather than dropping them', () => {
    const totals = channelTotals([order(line({ targetQty: 5 }))], 'No channel');
    expect(totals).toEqual([{ channel: 'No channel', target: 5, packed: 0 }]);
  });

  it('handles decimal-string quantities off the wire', () => {
    // Quantities arrive as decimal STRINGS; "10" + "5" would concatenate.
    const totals = channelTotals(
      [order(line({ channelName: 'Blinkit', targetQty: '10.5' as unknown as number }),
             line({ channelName: 'Blinkit', targetQty: '5.25' as unknown as number }))],
      'No channel',
    );
    expect(totals[0].target).toBeCloseTo(15.75, 5);
  });
});

describe('shouldOfferChannelFilter', () => {
  it('offers nothing when the day is one channel', () => {
    expect(shouldOfferChannelFilter([{ channel: 'Blinkit', target: 53, packed: 0 }])).toBe(false);
  });
  it('offers the filter once there is a real choice', () => {
    expect(
      shouldOfferChannelFilter([
        { channel: 'Blinkit', target: 53, packed: 0 },
        { channel: 'Flipkart', target: 20, packed: 0 },
      ]),
    ).toBe(true);
  });
});

describe('filterByChannel', () => {
  const orders = [
    order(line({ channelName: 'Blinkit', targetQty: 1 }), line({ channelName: 'Flipkart', targetQty: 2 })),
    order(line({ channelName: 'Flipkart', targetQty: 3 })),
  ];

  it('keeps only the chosen channel, and drops orders left with nothing', () => {
    const out = filterByChannel(orders, 'Blinkit');
    expect(out).toHaveLength(1);
    expect(out[0].lines.map((l) => l.channelName)).toEqual(['Blinkit']);
  });

  it('null means everything, untouched', () => {
    expect(filterByChannel(orders, null)).toHaveLength(2);
  });

  it('does not mutate the orders it was given', () => {
    filterByChannel(orders, 'Blinkit');
    expect(orders[0].lines).toHaveLength(2);
  });
});
