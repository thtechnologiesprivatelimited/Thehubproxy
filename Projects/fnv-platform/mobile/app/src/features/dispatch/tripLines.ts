import type { Dispatch, TripLine } from '../../core/api/contracts';

/** Trip lines bucketed per destination store. */
export interface StoreGroup {
  /** storeId when the payload carries it; falls back to the storeCode. */
  storeKey: string;
  storeCode: string;
  /** Present only when the trip lines carry storeId (the mock always does). */
  storeId?: string;
  lines: TripLine[];
}

/**
 * Groups trip lines by store, preserving first-seen order. Keyed by storeId
 * when present; the real GET /dispatches/{id}/trip does not carry storeId yet
 * (the backend will add it), so absent ids fall back to grouping by storeCode
 * — a single-store-per-code assumption.
 */
export function groupTripLines(lines: ReadonlyArray<TripLine>): StoreGroup[] {
  const groups: StoreGroup[] = [];
  const byKey = new Map<string, StoreGroup>();
  for (const line of lines) {
    const storeKey = line.storeId ?? line.storeCode;
    let group = byKey.get(storeKey);
    if (!group) {
      group = {
        storeKey,
        storeCode: line.storeCode,
        ...(line.storeId ? { storeId: line.storeId } : {}),
        lines: [],
      };
      byKey.set(storeKey, group);
      groups.push(group);
    }
    group.lines.push(line);
  }
  return groups;
}

/** How many lines the trip carries, whichever shape the list endpoint used. */
export function dispatchLineCount(dispatch: Dispatch): number {
  return typeof dispatch.lines === 'number' ? dispatch.lines : dispatch.lines.length;
}

/**
 * The trip's lines from the LIST payload — empty against the live backend,
 * which sends only a count. Callers use it as the offline fallback for the
 * detail fetch, so an empty list is the honest answer, not a bug.
 */
export function dispatchLines(dispatch: Dispatch): TripLine[] {
  return typeof dispatch.lines === 'number' ? [] : dispatch.lines;
}
