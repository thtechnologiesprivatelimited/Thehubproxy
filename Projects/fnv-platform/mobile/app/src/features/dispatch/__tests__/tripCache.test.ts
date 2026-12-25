import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Dispatch, TripResponse } from '../../../core/api/contracts';
import {
  loadTripDetail,
  loadTripsSnapshot,
  saveTripDetail,
  saveTripsSnapshot,
} from '../tripCache';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const TRIPS: Dispatch[] = [
  {
    id: 'd-1',
    driverName: 'Deepak Driver',
    driverUserId: 'u-driver-1',
    vehicleNumber: 'KA-05-AB-1234',
    status: 'confirmed',
    lines: [
      { id: 'dl-1', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Tomato', nameHi: 'टमाटर', grade: 'A', qty: 40 },
    ],
  },
];

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('trips offline snapshot (FR-DSP-08)', () => {
  it('round-trips the last loaded list for the same date', async () => {
    await saveTripsSnapshot('2026-07-15', TRIPS);
    const snapshot = await loadTripsSnapshot('2026-07-15');
    expect(snapshot?.date).toBe('2026-07-15');
    expect(snapshot?.savedAt).toEqual(expect.any(String));
    expect(snapshot?.dispatches).toEqual(TRIPS);
  });

  it('returns null for another date (yesterday\'s trips are not today\'s)', async () => {
    await saveTripsSnapshot('2026-07-14', TRIPS);
    expect(await loadTripsSnapshot('2026-07-15')).toBeNull();
  });

  it('returns null when nothing was cached or the cache is corrupt', async () => {
    expect(await loadTripsSnapshot('2026-07-15')).toBeNull();
    await AsyncStorage.setItem('fnv.dispatch.tripsSnapshot', '{not json');
    expect(await loadTripsSnapshot('2026-07-15')).toBeNull();
  });
});

const TRIP: TripResponse = {
  vehicleNumber: 'KA-05-AB-1234',
  status: 'confirmed',
  lines: [
    { id: 'dl-1', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Tomato', nameHi: 'टमाटर', grade: 'A', qty: 40 },
  ],
  containers: [{ storeId: 'st-1', storeCode: 'ST-01', assetType: 'crate', count: 3 }],
};

describe('trip detail offline cache (FR-DSP-08)', () => {
  it('round-trips lines AND container counts for one dispatch', async () => {
    await saveTripDetail('d-1', TRIP);
    const back = await loadTripDetail('d-1');
    expect(back).toEqual(TRIP);
    // The container counts are the half the list snapshot can never carry.
    expect(back?.containers).toEqual([
      { storeId: 'st-1', storeCode: 'ST-01', assetType: 'crate', count: 3 },
    ]);
  });

  it('is keyed per dispatch — another trip is not this trip', async () => {
    await saveTripDetail('d-1', TRIP);
    expect(await loadTripDetail('d-2')).toBeNull();
  });

  it('returns null when absent or corrupt', async () => {
    expect(await loadTripDetail('d-1')).toBeNull();
    await AsyncStorage.setItem('fnv.dispatch.trip.d-1', '{not json');
    expect(await loadTripDetail('d-1')).toBeNull();
    await AsyncStorage.setItem('fnv.dispatch.trip.d-1', '{"status":"confirmed"}');
    expect(await loadTripDetail('d-1')).toBeNull();
  });
});
