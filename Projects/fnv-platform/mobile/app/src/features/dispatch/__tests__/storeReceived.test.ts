import type { TripLine } from '../../../core/api/contracts';
import { groupTripLines } from '../tripLines';

/** Mirrors TripDetailView: a store is done when every line was received. */
function storeReceived(lines: TripLine[], sessionMarked = new Set<string>()) {
  const [group] = groupTripLines(lines);
  return group.lines.every((l) => l.received) || sessionMarked.has(group.storeKey);
}

const line = (id: string, received?: boolean): TripLine => ({
  id,
  storeId: 'st-1',
  storeCode: 'ST-1',
  nameEn: 'Avocado',
  nameHi: '',
  grade: 'A',
  qty: 1,
  ...(received === undefined ? {} : { received }),
});

describe('store received state survives reopening the trip', () => {
  // The bug: the live backend omitted `received`, so every() was false and a
  // delivered store re-offered "Record receiving" once the screen was reopened
  // and the in-session set was gone.
  it('reads received straight from the payload, with no session state', () => {
    expect(storeReceived([line('a', true), line('b', true)])).toBe(true);
  });

  it('stays pending while any line is unreceived', () => {
    expect(storeReceived([line('a', true), line('b', false)])).toBe(false);
  });

  // An older server that omits the field must not claim the store is done.
  it('treats a missing field as not received', () => {
    expect(storeReceived([line('a'), line('b')])).toBe(false);
  });

  // Offline: the receiving was queued this session, so trust the local mark.
  it('still honours a receiving recorded in this session', () => {
    expect(storeReceived([line('a')], new Set(['st-1']))).toBe(true);
  });
});
