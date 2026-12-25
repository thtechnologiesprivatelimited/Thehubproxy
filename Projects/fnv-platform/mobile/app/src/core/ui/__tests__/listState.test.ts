import { placeholderKind } from '../listState';

/**
 * "There is nothing to do" and "I could not find out" are opposite instructions
 * to the person reading them, and every list screen rendered both as the same
 * reassuring sentence:
 *
 *     query.isPending ? 'Loading…' : 'Nothing to receive'
 *
 * A failed request is neither pending nor holding data, so it fell through to
 * the empty message. A gatekeeper whose request had failed was told to go home
 * while lorries were arriving.
 */
describe('placeholderKind', () => {
  it('reports empty ONLY when the query actually succeeded', () => {
    expect(placeholderKind({ isPending: false, isError: false })).toBe('empty');
  });

  it('never reports empty for a failed query — the whole point', () => {
    expect(placeholderKind({ isPending: false, isError: true })).toBe('failed');
  });

  it('reports loading while the request is still in flight', () => {
    expect(placeholderKind({ isPending: true, isError: false })).toBe('loading');
  });

  // React Query can briefly show both while a retry is in flight. Pending wins:
  // a request that is being retried has not failed yet as far as the user is
  // concerned, and flashing a warning that then disappears is its own noise.
  it('prefers loading when a retry is in flight after an error', () => {
    expect(placeholderKind({ isPending: true, isError: true })).toBe('loading');
  });
});
