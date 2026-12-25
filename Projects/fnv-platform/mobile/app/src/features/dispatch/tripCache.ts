import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Dispatch, TripResponse } from '../../core/api/contracts';

const TRIPS_SNAPSHOT_KEY = 'fnv.dispatch.tripsSnapshot';
const TRIP_DETAIL_PREFIX = 'fnv.dispatch.trip.';

/** Last successfully loaded trips list, kept for offline viewing (FR-DSP-08). */
export interface TripsSnapshot {
  date: string;
  savedAt: string;
  dispatches: Dispatch[];
}

/** Best-effort: a failed write must never break the online path. */
export async function saveTripsSnapshot(date: string, dispatches: Dispatch[]): Promise<void> {
  const snapshot: TripsSnapshot = { date, savedAt: new Date().toISOString(), dispatches };
  try {
    await AsyncStorage.setItem(TRIPS_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Snapshot is a convenience copy only.
  }
}

/** Returns the cached list for the given date, or null (other day / corrupt / absent). */
export async function loadTripsSnapshot(date: string): Promise<TripsSnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(TRIPS_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TripsSnapshot>;
    if (parsed?.date !== date || !Array.isArray(parsed.dispatches)) return null;
    return parsed as TripsSnapshot;
  } catch {
    return null;
  }
}

/**
 * FR-DSP-08 needs the *whole* trip offline — stores, items, quantities and
 * container counts — but the list endpoint sends `lines` as a count, so the
 * list snapshot alone leaves the detail screen empty. React Query's in-memory
 * cache covers the same session only; a driver who backgrounds the app on the
 * route loses it. So each successful detail load is written through here.
 */
export async function saveTripDetail(dispatchId: string, trip: TripResponse): Promise<void> {
  try {
    await AsyncStorage.setItem(TRIP_DETAIL_PREFIX + dispatchId, JSON.stringify(trip));
  } catch {
    // Snapshot is a convenience copy only.
  }
}

/** The last loaded detail for this dispatch, or null (absent / corrupt). */
export async function loadTripDetail(dispatchId: string): Promise<TripResponse | null> {
  try {
    const raw = await AsyncStorage.getItem(TRIP_DETAIL_PREFIX + dispatchId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TripResponse>;
    if (!Array.isArray(parsed?.lines)) return null;
    return parsed as TripResponse;
  } catch {
    return null;
  }
}
