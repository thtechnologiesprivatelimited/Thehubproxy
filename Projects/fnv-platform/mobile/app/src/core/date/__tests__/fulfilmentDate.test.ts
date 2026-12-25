import { defaultFulfilmentDate, fulfilmentDateLabel } from '../FulfilmentDateProvider';

/**
 * The warehouse buys, grades and packs on D-1 for an indent dated D, so the
 * day staff are working on is tomorrow's. Every operational screen used to
 * hardcode today, which showed an empty board on a busy afternoon — these
 * pin the default so that cannot silently regress.
 */
describe('fulfilment date', () => {
  function freeze(iso: string): void {
    jest.useFakeTimers().setSystemTime(new Date(`${iso}T12:00:00`));
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  it('defaults to tomorrow, not today', () => {
    freeze('2026-07-22');
    expect(defaultFulfilmentDate()).toBe('2026-07-23');
  });

  it('rolls over a month end', () => {
    freeze('2026-07-31');
    expect(defaultFulfilmentDate()).toBe('2026-08-01');
  });

  it('rolls over a year end', () => {
    freeze('2026-12-31');
    expect(defaultFulfilmentDate()).toBe('2027-01-01');
  });

  it('names the days around today in the words the floor uses', () => {
    freeze('2026-07-22');
    expect(fulfilmentDateLabel('2026-07-22')).toBe('Today');
    expect(fulfilmentDateLabel('2026-07-23')).toBe('Tomorrow');
    expect(fulfilmentDateLabel('2026-07-21')).toBe('Yesterday');
  });

  it('falls back to a dated label further out', () => {
    freeze('2026-07-22');
    const label = fulfilmentDateLabel('2026-07-28');
    expect(label).not.toBe('Tomorrow');
    expect(label).toContain('Jul');
  });
});
