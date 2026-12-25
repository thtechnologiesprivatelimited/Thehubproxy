/**
 * Mirrors completionChip in SegregationScreen. Dispatch loads only CONFIRMED
 * segregation lines, so a store marked complete with pending lines leaves
 * packed produce behind — the chip must not read as "done".
 */
function chip(complete: boolean, pending: number) {
  if (complete && pending > 0) return { label: `Complete · ${pending} not shipping`, tone: 'danger' };
  if (complete) return { label: 'Complete', tone: 'success' };
  return { label: 'Pending', tone: 'warning' };
}

describe('segregation completion chip', () => {
  it('flags a completed store that still has unconfirmed lines', () => {
    expect(chip(true, 2)).toEqual({ label: 'Complete · 2 not shipping', tone: 'danger' });
  });

  it('stays green only when nothing is left behind', () => {
    expect(chip(true, 0)).toEqual({ label: 'Complete', tone: 'success' });
  });

  it('shows an incomplete store as pending', () => {
    expect(chip(false, 3).tone).toBe('warning');
  });

  // An incomplete store with everything confirmed is still not complete — it
  // just has not been signed off yet.
  it('does not call an unsigned store complete', () => {
    expect(chip(false, 0)).toEqual({ label: 'Pending', tone: 'warning' });
  });
});
