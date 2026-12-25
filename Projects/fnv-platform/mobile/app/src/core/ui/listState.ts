/**
 * Which of the three states a list is in.
 *
 * Its own module, deliberately: the component imports the language provider,
 * which reaches AsyncStorage, which a unit test cannot load. The rule is the
 * part worth testing — the bug was never in the markup, it was in treating a
 * failed query as an empty one.
 */
export type PlaceholderKind = 'loading' | 'failed' | 'empty';

export function placeholderKind(query: {
  isPending: boolean;
  isError: boolean;
}): PlaceholderKind {
  // Pending wins over error: React Query reports both while a retry is in
  // flight, and flashing a warning that then vanishes is its own noise.
  if (query.isPending) return 'loading';
  if (query.isError) return 'failed';
  return 'empty';
}
