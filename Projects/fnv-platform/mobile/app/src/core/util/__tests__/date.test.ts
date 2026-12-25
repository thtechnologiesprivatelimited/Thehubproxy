import { shiftedISO, todayISO } from '../date';

/**
 * The shortfall hint on the purchase screen asks for "30 days back" and
 * "yesterday". Doing that with string arithmetic silently produces dates like
 * 2026-03-00 at a month boundary, so the helper steps a real Date — these
 * lock that in.
 */
describe('shiftedISO', () => {
  // Midday local keeps the frozen instant inside the intended calendar day
  // whatever the machine's timezone.
  function freeze(iso: string): void {
    jest.useFakeTimers().setSystemTime(new Date(`${iso}T12:00:00`));
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns today for a zero shift', () => {
    freeze('2026-07-22');
    expect(shiftedISO(0)).toBe('2026-07-22');
    expect(todayISO()).toBe('2026-07-22');
  });

  it('steps back across a month boundary', () => {
    freeze('2026-03-05');
    expect(shiftedISO(-1)).toBe('2026-03-04');
    // 30 days before 5 Mar 2026 lands in February, not on a 0th day.
    expect(shiftedISO(-30)).toBe('2026-02-03');
  });

  it('handles a leap day', () => {
    freeze('2028-03-01');
    expect(shiftedISO(-1)).toBe('2028-02-29');
  });

  it('steps back across a year boundary', () => {
    freeze('2026-01-02');
    expect(shiftedISO(-5)).toBe('2025-12-28');
  });

  it('pads single-digit months and days', () => {
    freeze('2026-11-10');
    expect(shiftedISO(-9)).toBe('2026-11-01');
    expect(shiftedISO(-70)).toBe('2026-09-01');
  });
});
