import type { WorkOrder, WorkOrderLineStatus } from '../../../core/api/contracts';
import { sortWorkOrders } from '../lineStatus';

/**
 * This test used to pass while the screen was broken, in three compounding
 * ways worth remembering:
 *
 *  1. It COPIED the ordering logic into this file instead of importing it, so
 *     it verified a duplicate rather than the code that ships.
 *  2. Its fixture generator only accepted 'assigned' | 'in_progress' | 'packed',
 *     so it could never produce the `segregated` value that actually triggers
 *     the bug.
 *  3. The copied predicate asked `every(l => l.status === 'packed')`, and a
 *     store-assigned line moves past `packed` to `segregated` inside the same
 *     packing transaction — on preview, 0 of 10 lines were at `packed`.
 *
 * So a finished order never sank, and the packer's list stayed pinned all day.
 * It now imports the real function and its fixtures span the whole vocabulary.
 */
const wo = (id: string, ...statuses: WorkOrderLineStatus[]): WorkOrder => ({
  id,
  assignedName: id,
  assignedUserId: id,
  status: 'in_progress',
  lines: statuses.map((status, i) => ({
    id: `${id}-${i}`,
    itemId: 'i',
    nameEn: 'Item',
    nameHi: '',
    grade: 'A' as const,
    targetQty: 1,
    packCount: 1,
    storeCode: 'ST',
    status,
    packedQty: status === 'assigned' || status === 'in_progress' ? 0 : 1,
    uomMode: 'kg' as const,
    kgPerPack: null,
    unitsPerPack: null,
  })),
});

const ids = (orders: WorkOrder[]) => sortWorkOrders(orders).map((o) => o.id);

describe('sortWorkOrders', () => {
  // The case the old test could not express, and the one that was live.
  it('sinks an order whose lines have gone on to segregated', () => {
    expect(ids([wo('seg', 'segregated'), wo('open', 'assigned')])).toEqual(['open', 'seg']);
  });

  it('sinks labeled lines too', () => {
    expect(ids([wo('lab', 'labeled'), wo('open', 'in_progress')])).toEqual(['open', 'lab']);
  });

  it('treats an all-cancelled order as needing no packer', () => {
    expect(ids([wo('cancelled', 'cancelled'), wo('open', 'assigned')])).toEqual(['open', 'cancelled']);
  });

  it('sinks fully packed orders and floats ones with work left', () => {
    expect(ids([wo('A', 'packed'), wo('B', 'assigned'), wo('C', 'segregated'), wo('D', 'in_progress')]))
      .toEqual(['B', 'D', 'A', 'C']);
  });

  // A part-packed order is still work: one finished line must not sink it.
  it('keeps a partly packed order at the top', () => {
    expect(ids([wo('done', 'segregated'), wo('half', 'segregated', 'assigned')])).toEqual(['half', 'done']);
  });

  // An order with no lines has nothing to pack, but it is not finished either —
  // treating it as done would hide an empty order the supervisor should notice.
  it('does not treat an empty order as finished', () => {
    const empty: WorkOrder = { ...wo('empty'), lines: [] };
    expect(ids([wo('done', 'segregated'), empty])).toEqual(['empty', 'done']);
  });

  it('is stable within each group', () => {
    expect(ids([wo('p1', 'assigned'), wo('p2', 'assigned'), wo('d1', 'segregated')]))
      .toEqual(['p1', 'p2', 'd1']);
  });
});
