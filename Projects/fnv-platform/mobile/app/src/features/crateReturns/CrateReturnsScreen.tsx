import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { crateStores, crateVendors } from '../../core/api/contracts';
import type { CrateMovement, CrateMovementsResponse } from '../../core/api/contracts';
import type {
  CrateBalancesResponse,
  CrateStoreBalance,
  CrateVendorBalance,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { appOutbox } from '../../core/outbox/appOutbox';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { StatusChip } from '../../core/ui/StatusChip';
import type { StatusTone } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { buildCrateReturn, CrateReturnValidationError, submitCrateReturn } from './crateReturnsSubmit';

type Step = 'pickVendor' | 'return' | 'result';
type Result = { kind: 'created' } | { kind: 'queued' };

/**
 * Crate returns (FR-CRT-03/05): the standalone field flow for empties coming
 * back — from a vendor at the mandi, or collected from a store.
 *
 * The store side is here as well as on the dispatch trip card, because the trip
 * card only reaches stores on THAT trip: crates left behind on an earlier run
 * were unreachable without hunting down the old trip, so they simply never got
 * booked back in. Pick a party with an outstanding balance, enter
 * how many crates are going back, and submit offline-first; the backend rejects
 * a count beyond the outstanding balance and the SyncEngine replays a queued
 * return with Idempotency-Key = opId once back online.
 */
export function CrateReturnsScreen() {
  const { t } = useLanguage();
  const api = useApiClient();

  const query = useQuery({
    queryKey: ['crate-balances'],
    queryFn: () => api.request<CrateBalancesResponse>('/api/v1/crates/balances'),
  });
  // Return | History tabs. History used to be a toggle buried under the vendor
  // and store lists; it is a first-class view now, and each movement reads as a
  // plain-language event (what happened, how many, with whom, when) instead of a
  // bare "+1".
  const [view, setView] = useState<'return' | 'history'>('return');
  const [histFilter, setHistFilter] = useState<'all' | 'back' | 'out'>('all');
  const historyQuery = useQuery({
    queryKey: ['crate-movements'],
    queryFn: () => api.request<CrateMovementsResponse>('/api/v1/crates/movements'),
    enabled: view === 'history',
  });

  const [step, setStep] = useState<Step>('pickVendor');
  const [vendor, setVendor] = useState<CrateVendorBalance | null>(null);
  const [store, setStore] = useState<CrateStoreBalance | null>(null);
  const [count, setCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  // One return form serves both sides; these read from whichever is selected.
  const partyName = vendor ? vendor.name : (store?.storeName ?? '');
  const outstanding = vendor
    ? Number(vendor.crates) || 0
    : Number(store?.outstanding ?? 0) || 0;
  const overCount = count > outstanding;

  const openVendor = (v: CrateVendorBalance) => {
    setStore(null);
    setVendor(v);
    setCount(1);
    setError(null);
    setStep('return');
  };

  const openStore = (st: CrateStoreBalance) => {
    setVendor(null);
    setStore(st);
    setCount(1);
    setError(null);
    setStep('return');
  };

  const goBack = () => {
    setError(null);
    setStep('pickVendor');
    setVendor(null);
    setStore(null);
  };

  const onDone = () => {
    setResult(null);
    setVendor(null);
    setStore(null);
    setStep('pickVendor');
    void query.refetch();
  };

  const onSubmit = async () => {
    if (!vendor && !store) return;
    setError(null);
    let req;
    try {
      req = buildCrateReturn(
        vendor
          ? { party: 'vendor', partyId: vendor.vendorId, assetType: 'crate', count }
          // A store row is per asset type, so the type is not a guess: an
          // insulated box must not be booked back as a crate.
          : { party: 'store', partyId: store!.storeId, assetType: store!.assetType, count },
      );
    } catch (e) {
      if (e instanceof CrateReturnValidationError) {
        setError(t(e.code));
        return;
      }
      throw e;
    }
    setSubmitting(true);
    const res = await submitCrateReturn(api, appOutbox, req);
    setSubmitting(false);
    switch (res.status) {
      case 'created':
        setResult({ kind: 'created' });
        setStep('result');
        break;
      case 'queued':
        setResult({ kind: 'queued' });
        setStep('result');
        break;
      case 'rejected':
        setError(res.message);
        break;
    }
  };

  // ---- result ----
  if (step === 'result' && result) {
    return (
      <View style={styles.centered}>
        <StatusChip
          label={result.kind === 'created' ? t('crateReturnSaved') : t('willSync')}
          tone={result.kind === 'created' ? 'success' : 'warning'}
        />
        <View style={styles.fullWidth}>
          <BigActionButton label={t('done')} onPress={onDone} testID="crate-done" />
        </View>
      </View>
    );
  }

  // ---- return form ----
  if (step === 'return' && (vendor || store)) {
    return (
      <View style={styles.container}>
        <View style={styles.stepHeader}>
          <Pressable accessibilityRole="button" onPress={goBack} style={styles.backButton} testID="crate-back">
            <Text style={styles.backText}>‹ {t('back')}</Text>
          </Pressable>
          <Text style={styles.itemBadge}>{partyName}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{partyName}</Text>
          {store ? (
            <StatusChip
              label={store.assetType === 'crate' ? t('assetCrate') : t('assetInsulatedBox')}
              tone="info"
            />
          ) : null}
          <View style={styles.systemRow}>
            <Text style={styles.systemLabel}>{t('cratesOutstanding')}</Text>
            <Text style={styles.systemValue} testID="crate-outstanding">
              {outstanding}
            </Text>
          </View>
          <Stepper
            label={t('countLabel')}
            value={count}
            onChange={(n) => {
              setCount(n);
              setError(null);
            }}
            min={1}
            testID="crate-count"
          />
          {overCount ? (
            <Text style={styles.errorText}>
              {t('cratesOutstanding')}: {outstanding}
            </Text>
          ) : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton
            label={t('saveCrateReturn')}
            onPress={() => void onSubmit()}
            disabled={count < 1 || overCount}
            loading={submitting}
            testID="crate-submit"
          />
        </ScrollView>
      </View>
    );
  }

  // ---- main: Return | History ----
  const describe = (m: CrateMovement): { label: string; tone: StatusTone } => {
    switch (m.reason) {
      case 'crate_return':
        return { label: t('crateReturnedToVendor'), tone: 'success' };
      case 'store_return':
        return { label: t('crateCollectedFromStore'), tone: 'success' };
      case 'dispatch':
        return { label: t('crateSentOnDispatch'), tone: 'info' };
      case 'opening_balance':
        return { label: t('crateOpeningBalance'), tone: 'neutral' };
      case 'crate_adjustment':
        return { label: t('crateAdjustment'), tone: 'warning' };
      case 'purchase':
        return { label: t('crateReceivedOnPurchase'), tone: 'neutral' };
      default:
        return {
          label: m.reason ? m.reason.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—',
          tone: m.direction === 'back' ? 'success' : 'neutral',
        };
    }
  };
  const moves = historyQuery.data?.movements ?? [];
  const filteredMoves = moves.filter((m) => (histFilter === 'all' ? true : m.direction === histFilter));

  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setView('return')}
          style={[styles.tab, view === 'return' && styles.tabActive]}
          testID="crate-tab-return"
        >
          <Text style={[styles.tabText, view === 'return' && styles.tabTextActive]}>{t('returnsTab')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setView('history')}
          style={[styles.tab, view === 'history' && styles.tabActive]}
          testID="crate-tab-history"
        >
          <Text style={[styles.tabText, view === 'history' && styles.tabTextActive]}>{t('historyTab')}</Text>
        </Pressable>
      </View>

      {view === 'return' ? (
        <FlatList
          data={crateVendors(query.data)}
          keyExtractor={(v) => v.vendorId}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={<Text style={styles.listTitle}>{t('returnCratesToVendor')}</Text>}
          ListEmptyComponent={
            <ListPlaceholder query={query} empty={t('noVendorCrates')} />
          }
          renderItem={({ item: v }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => openVendor(v)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              testID={`crate-vendor-${v.vendorId}`}
            >
              <View style={styles.rowMain}>
                <Text style={styles.rowName}>{v.name}</Text>
                <Text style={styles.rowMeta}>
                  {v.crates} {t('cratesOutstanding')}
                </Text>
              </View>
              <Text style={styles.rowTotal}>{v.crates}</Text>
            </Pressable>
          )}
          ListFooterComponent={
            <View style={styles.storeBlock}>
              <Text style={styles.listTitle}>{t('collectFromStores')}</Text>
              {crateStores(query.data).length === 0 ? (
                <Text style={styles.emptyText}>{t('noStoreCrates')}</Text>
              ) : (
                crateStores(query.data).map((st) => (
                  <Pressable
                    key={`${st.storeId}-${st.assetType}`}
                    accessibilityRole="button"
                    onPress={() => openStore(st)}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    testID={`crate-store-${st.storeId}-${st.assetType}`}
                  >
                    <View style={styles.rowMain}>
                      <Text style={styles.rowName}>{st.storeName}</Text>
                      <Text style={styles.rowMeta}>
                        {st.assetType === 'crate' ? t('assetCrate') : t('assetInsulatedBox')}
                      </Text>
                    </View>
                    <Text style={styles.rowTotal}>{st.outstanding}</Text>
                  </Pressable>
                ))
              )}
            </View>
          }
        />
      ) : (
        <FlatList
          data={filteredMoves}
          keyExtractor={(_, i) => String(i)}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <View style={styles.filterRow}>
              {(['all', 'back', 'out'] as const).map((f) => (
                <Pressable
                  key={f}
                  accessibilityRole="button"
                  onPress={() => setHistFilter(f)}
                  style={[styles.filterChip, histFilter === f && styles.filterChipActive]}
                  testID={`crate-filter-${f}`}
                >
                  <Text style={[styles.filterChipText, histFilter === f && styles.filterChipTextActive]}>
                    {f === 'all'
                      ? t('crateFilterAll')
                      : f === 'back'
                        ? t('crateFilterReturns')
                        : t('crateFilterIssued')}
                  </Text>
                </Pressable>
              ))}
            </View>
          }
          ListEmptyComponent={
            <ListPlaceholder query={historyQuery} empty={t('noCrateHistory')} />
          }
          renderItem={({ item: m, index: i }) => {
            const d = describe(m);
            const asset = m.assetType === 'insulated_box' ? t('assetInsulatedBox') : t('assetCrate');
            const side = m.side === 'vendor' ? t('crateSideVendor') : t('crateSideStore');
            return (
              <View style={styles.moveCard} testID={`crate-move-${i}`}>
                <View style={styles.moveTopRow}>
                  <StatusChip label={d.label} tone={d.tone} />
                  <Text style={[styles.moveQty, m.direction === 'back' ? styles.qtyBack : styles.qtyOut]}>
                    {m.count}
                  </Text>
                </View>
                <Text style={styles.moveParty}>
                  {asset} · {m.party || '—'}
                </Text>
                <Text style={styles.moveMeta}>
                  {side} · {formatMoveTime(m.ts)}
                  {m.by ? ` · ${m.by}` : ''}
                </Text>
              </View>
            );
          }}
        />
      )}
    </View>
  );
}

/** yyyy-mm-dd hh:mm from the ISO-ish ts the backend sends. */
function formatMoveTime(ts: string): string {
  return ts.replace('T', ' ').slice(0, 16);
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  tab: {
    flex: 1,
    minHeight: touch.minTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tabActive: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  tabText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  tabTextActive: {
    color: colors.brand,
  },
  filterRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  filterChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  filterChipActive: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  filterChipText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  filterChipTextActive: {
    color: colors.brand,
  },
  moveCard: {
    gap: spacing.xs,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  moveTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  moveQty: {
    fontSize: typography.title,
    fontWeight: '700',
  },
  qtyBack: { color: colors.success },
  qtyOut: { color: colors.textSecondary },
  moveParty: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  moveMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  storeBlock: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  listTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  row: {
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
  rowPressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  rowMain: {
    flex: 1,
    gap: spacing.xs,
  },
  rowName: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  rowMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  rowTotal: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.brand,
  },
  emptyText: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    gap: spacing.sm,
  },
  backButton: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
    paddingRight: spacing.md,
  },
  backText: {
    color: colors.brand,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  itemBadge: {
    flexShrink: 1,
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  form: {
    padding: spacing.md,
    gap: spacing.md,
  },
  stepTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  systemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget,
  },
  systemLabel: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  systemValue: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
  },
  centered: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.lg,
  },
  fullWidth: {
    width: '100%',
  },
});

export default CrateReturnsScreen;
