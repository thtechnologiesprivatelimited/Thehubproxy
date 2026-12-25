import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../core/api/client';
import type { Dispatch, DispatchesResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import type { TranslationKey } from '../../core/i18n/translations';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { StatusChip, type StatusTone } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { todayISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { Segmented } from '../../core/ui/Segmented';
import SegregationScreen from '../segregation/SegregationScreen';
import { loadTripsSnapshot, saveTripsSnapshot, type TripsSnapshot } from './tripCache';
import { dispatchLineCount } from './tripLines';
import NewTripView from './NewTripView';
import TripDetailView from './TripDetailView';

type DispatchTab = 'stores' | 'trips';

const STATUS_KEY: Record<string, TranslationKey> = {
  draft: 'statusDraft',
  pending: 'statusPending',
  in_progress: 'statusInProgress',
  confirmed: 'statusConfirmed',
};

const STATUS_TONE: Record<string, StatusTone> = {
  draft: 'warning',
  pending: 'neutral',
  in_progress: 'info',
  confirmed: 'success',
};

/**
 * B5 dispatch. Drivers (DSP write_own) land on "My trips" — today's trips
 * scoped to them; Supervisors/Admins (DSP write/full) see every driver's
 * trips and get "New trip", so the whole load-out happens on the phone
 * instead of in the admin panel. Tapping a trip opens the store-grouped
 * detail with the send-off, receiving, damage-return and crate-return flows.
 */
export function DispatchScreen() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const [selected, setSelected] = useState<Dispatch | null>(null);
  // Supervisors ready stores and build trips; a store is prepared in "Stores"
  // (segregation: confirm packed quantities) and then dispatched in "Trips".
  const [tab, setTab] = useState<DispatchTab>('stores');

  const level = user?.permissions.DSP ?? 'none';
  // The backend already scopes drivers to their own trips via the bearer
  // token; the client filter keeps the mock (which has no auth context)
  // honest too.
  const scopeUserId = level === 'write_own' ? (user?.id ?? null) : null;
  const canDispatch = level === 'write' || level === 'full';

  if (selected) {
    return (
      <TripDetailView
        dispatch={selected}
        canDispatch={canDispatch}
        onClose={() => setSelected(null)}
      />
    );
  }

  // Drivers (write_own) only run their own trips — no store preparation.
  if (!canDispatch) {
    return <TripsListView scopeUserId={scopeUserId} canCreate={false} onOpen={setSelected} />;
  }

  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        <Segmented<DispatchTab>
          options={[
            { value: 'stores', label: t('storesTab') },
            { value: 'trips', label: t('tripsTab') },
          ]}
          value={tab}
          onChange={setTab}
          testID="dispatch-tabs"
        />
      </View>
      {tab === 'stores' ? (
        <SegregationScreen />
      ) : (
        <TripsListView scopeUserId={null} canCreate onOpen={setSelected} />
      )}
    </View>
  );
}

function TripsListView({
  scopeUserId,
  canCreate,
  onOpen,
}: {
  scopeUserId: string | null;
  canCreate: boolean;
  onOpen: (dispatch: Dispatch) => void;
}) {
  const { t } = useLanguage();
  const api = useApiClient();
  const { date } = useFulfilmentDate();
  const [creating, setCreating] = useState(false);

  const query = useQuery({
    queryKey: ['dispatches', date],
    queryFn: async () => {
      const data = await api.request<DispatchesResponse>(`/api/v1/dispatches?date=${date}`);
      // Keep the last good list for offline viewing (FR-DSP-08 spirit).
      await saveTripsSnapshot(date, data.dispatches);
      return data;
    },
  });

  // request() throws ApiError for HTTP errors and rethrows raw network
  // failures — only the latter fall back to the offline snapshot.
  const offline = query.isError && !(query.error instanceof ApiError);
  const [snapshot, setSnapshot] = useState<TripsSnapshot | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (offline) {
      void loadTripsSnapshot(date).then((snap) => {
        if (!cancelled) setSnapshot(snap);
      });
    } else {
      setSnapshot(null);
    }
    return () => {
      cancelled = true;
    };
  }, [offline, date]);

  const showingSnapshot = !query.data && offline && snapshot !== null;
  const source = query.data?.dispatches ?? (showingSnapshot ? snapshot.dispatches : []);
  const dispatches = source.filter((d) => !scopeUserId || d.driverUserId === scopeUserId);

  if (creating) {
    return (
      <NewTripView
        onClose={() => {
          setCreating(false);
          void query.refetch();
        }}
      />
    );
  }

  if (query.isError && !showingSnapshot) {
    return (
      <View style={styles.container}>
        <View style={styles.centered}>
          <Text style={styles.errorText}>
            {query.error instanceof Error ? query.error.message : t('somethingWentWrong')}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => void query.refetch()} style={styles.retry}>
            <Text style={styles.retryText}>{t('retry')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      <View style={styles.titleRow}>
        <Text style={styles.title}>{scopeUserId ? t('myTrips') : t('allTrips')}</Text>
        {showingSnapshot ? (
          <StatusChip label={t('offlineCopy')} tone="warning" testID="trips-offline-copy" />
        ) : null}
      </View>
      <FlatList
        data={dispatches}
        keyExtractor={(dispatch) => dispatch.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <ListPlaceholder query={query} empty={t('noTrips')} />
        }
        renderItem={({ item: dispatch }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => onOpen(dispatch)}
            style={({ pressed }) => [styles.tripCard, pressed && styles.tripCardPressed]}
            testID={`trip-${dispatch.id}`}
          >
            <View style={styles.tripMain}>
              <Text style={styles.vehicle}>{dispatch.vehicleNumber}</Text>
              <Text style={styles.tripMeta}>
                {/* Without the driver's name a supervisor looking at three vans
                    cannot tell whose trip is whose. A driver already knows. */}
                {scopeUserId ? '' : `${dispatch.driverName} · `}
                {dispatchLineCount(dispatch)} {t('linesLabel')}
              </Text>
            </View>
            <StatusChip
              label={STATUS_KEY[dispatch.status] ? t(STATUS_KEY[dispatch.status]) : dispatch.status}
              tone={STATUS_TONE[dispatch.status] ?? 'neutral'}
            />
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        )}
      />
      {canCreate ? (
        <View style={styles.footer}>
          <BigActionButton label={t('newTrip')} onPress={() => setCreating(true)} testID="new-trip" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  tabs: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  title: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  tripCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.5,
  },
  tripCardPressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  tripMain: {
    flex: 1,
    gap: spacing.xs,
  },
  vehicle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  tripMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  chevron: {
    fontSize: typography.display,
    color: colors.brand,
    fontWeight: '700',
  },
  emptyText: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
  centered: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  errorText: {
    fontSize: typography.body,
    color: colors.danger,
    textAlign: 'center',
  },
  retry: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  retryText: {
    color: colors.brand,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  footer: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});

export default DispatchScreen;
