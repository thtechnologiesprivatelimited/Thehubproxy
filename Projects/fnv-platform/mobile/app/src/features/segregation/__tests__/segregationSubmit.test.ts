import { buildLineConfirm, buildStoreComplete, SegregationValidationError } from '../segregationSubmit';

describe('buildLineConfirm', () => {
  it('confirm at packed qty → empty body when adjustText is null', () => {
    expect(buildLineConfirm(null)).toEqual({});
  });

  it('adjust → { confirmedQty } for a valid non-negative number', () => {
    expect(buildLineConfirm('45')).toEqual({ confirmedQty: '45' });
    expect(buildLineConfirm('0')).toEqual({ confirmedQty: '0' });
  });

  it('rejects a blank or invalid adjust entry with enterValidAmount', () => {
    for (const text of ['', '   ', 'abc', '-5']) {
      try {
        buildLineConfirm(text);
        throw new Error('should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(SegregationValidationError);
        expect((e as SegregationValidationError).code).toBe('enterValidAmount');
      }
    }
  });
});

describe('buildStoreComplete', () => {
  it('plain complete carries just the date', () => {
    expect(buildStoreComplete('2026-07-20')).toEqual({ date: '2026-07-20' });
  });

  it('override complete adds the reason (SEG-05)', () => {
    expect(buildStoreComplete('2026-07-20', 'short-packed, approved by supervisor')).toEqual({
      date: '2026-07-20',
      overrideReason: 'short-packed, approved by supervisor',
    });
  });

  it('an empty reason is omitted, leaving a plain complete', () => {
    expect(buildStoreComplete('2026-07-20', '')).toEqual({ date: '2026-07-20' });
  });
});
