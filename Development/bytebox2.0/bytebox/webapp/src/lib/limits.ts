/**
 * How many files `api.allFiles` pulls in one request.
 *
 * High enough to cover any realistic account, low enough that a pathological one
 * degrades into a stated "at least" rather than an unbounded download.
 *
 * Lives on its own, with no imports, so the pure aggregation code can use it
 * without dragging the API client (and its browser globals) along.
 */
export const ALL_FILES_LIMIT = 20_000;
