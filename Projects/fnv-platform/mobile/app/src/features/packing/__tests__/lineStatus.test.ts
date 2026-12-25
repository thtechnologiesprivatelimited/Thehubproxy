import { isPackedOrBeyond } from '../lineStatus';

/**
 * Verified on the emulator: a Baby Potato line reading "Target: 5 kg · Packed:
 * 5 kg", already segregated, opened onto an empty packing form with a Save
 * button and offered no label — because the screen asked `status === 'packed'`
 * and the line had moved past that value.
 */
describe('isPackedOrBeyond', () => {
  it('is true for every status at or past packing', () => {
    expect(isPackedOrBeyond('packed')).toBe(true);
    expect(isPackedOrBeyond('labeled')).toBe(true);
    // The one that was live: a segregated line is finished, not unpacked.
    expect(isPackedOrBeyond('segregated')).toBe(true);
  });

  it('is false while there is still packing to do', () => {
    expect(isPackedOrBeyond('assigned')).toBe(false);
    expect(isPackedOrBeyond('in_progress')).toBe(false);
  });

  it('is false for a cancelled line, which was never packed', () => {
    expect(isPackedOrBeyond('cancelled')).toBe(false);
  });
});
