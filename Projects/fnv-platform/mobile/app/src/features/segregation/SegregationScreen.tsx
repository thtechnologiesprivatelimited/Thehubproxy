import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../core/api/client';
import type {
  SegregationLine,
  SegregationResponse,
  SegregationStore,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import type { TranslationKey } from '../../core/i18n/translations';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { DropdownFilter } from '../../core/ui/DropdownFilter';
import { FieldInput } from '../../core/ui/FieldInput';
import { StatusChip, type StatusTone } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { todayISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { qtyOf } from '../../core/util/number';
import { buildLineConfirm, buildStoreComplete, SegregationValidationError } from './segregationSubmit';

/**
 * Segregation: store cards with completion state; per-line confirm (PATCH
 * with an empty body = confirm at packed qty), adjust (explicit confirmedQty)
 * and a complete-store action that prompts for an override reason on 409.
 * Users with SEG read (packers, drivers) get the same view without buttons.
 */
/**
 * A store can be marked complete while lines are still unconfirmed — either by
 * overriding at completion time, or because more packing landed afterwards.
 * Dispatch only loads CONFIRMED lines, so those stragglers are packed produce
 * that will quietly never leave the building. A plain green "Complete" reads as
 * nothing-to-do, so the chip has to say otherwise.
 */
function completionChip(
  complete: boolean,
  pending: number,
  t: (k: TranslationKey) => string,
): { label: string; tone: StatusTone } {
  if (complete && pending > 0) {
    return { label: `${t('storeComplete')} · ${pending} ${t('notShipping')}`, tone: 'danger' };
  }
  if (complete) return { label: t('storeComplete'), tone: 'success' };
  return { label: t('statusPending'), tone: 'warning' };
}

/**
 * Pending lines first, confirmed sink to the bottom. The supervisor works the
 * list top-down confirming what is left, so a line that is done should get out
 * of the way — and stable within each group, so the order does not reshuffle
 * as lines are confirmed one by one.
 */
function orderedLines(lines: SegregationLine[]): SegregationLine[] {
  const pending = lines.filter((l) => l.status !== 'confirmed');
  const done = lines.filter((l) => l.status === 'confirmed');
  return [...pending, ...done];
}

export function SegregationScreen() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const api = useApiClient();
  const { date } = useFulfilmentDate();

  const level = user?.permissions.SEG ?? 'none';
  const readOnly = level === 'read';

  const query = useQuery({
    queryKey: ['segregation', date],
    queryFn: () => api.request<SegregationResponse>(`/api/v1/segregation?date=${date}`),
    // The segregation board is a shared workspace: a supervisor confirms lines
    // or completes a store in admin while this screen is open in the hall.
    // Without polling the phone kept showing whatever it loaded with, so a
    // store completed in admin still read as pending until someone pulled to
    // refresh. Matches the admin packing board's cadence.
    refetchInterval: 30_000,
  });

  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const [channel, setChannel] = useState<string | null>(null);
  // The packed quantity the supervisor types per line, keyed by line id. Seeded
  // from the line's confirmed-or-packed figure when the box is first shown, so
  // an untouched line saves at what was packed.
  const [qtyByLine, setQtyByLine] = useState<Record<string, string>>({});
  const [savingAll, setSavingAll] = useState(false);
  const [busyLineId, setBusyLineId] = useState<string | null>(null);
  const [adjustingLineId, setAdjustingLineId] = useState<string | null>(null);
  const [adjustText, setAdjustText] = useState('');
  const [completing, setCompleting] = useState(false);
  const [overridePrompt, setOverridePrompt] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The line a confirm error belongs to, so the reason shows at the row the
  // supervisor tapped rather than in a shared slot below a long list.
  const [errorLineId, setErrorLineId] = useState<string | null>(null);

  const stores = query.data?.stores ?? [];
  const selected = stores.find((store) => store.storeId === selectedStoreId) ?? null;
  const channelOptions = [...new Set(stores.map((s) => s.channel).filter((c): c is string => !!c))].sort();
  const visibleStores = channel ? stores.filter((s) => s.channel === channel) : stores;

  const itemName = (line: SegregationLine) =>
    lang === 'hi' && line.nameHi ? line.nameHi : line.nameEn;

  const confirmLine = async (line: SegregationLine, confirmedQty?: string) => {
    setError(null);
    setErrorLineId(null);
    setBusyLineId(line.id);
    try {
      await api.request(`/api/v1/segregation/lines/${line.id}`, {
        method: 'PATCH',
        // Empty body confirms at the packed quantity.
        body: confirmedQty === undefined ? {} : { confirmedQty },
      });
      setAdjustingLineId(null);
      setAdjustText('');
      await query.refetch();
    } catch (e) {
      // The reserve-against-packed 409 (ADR 0005) names the packed-and-unclaimed
      // quantity; pin it to this line so it renders in-place.
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
      setErrorLineId(line.id);
    } finally {
      setBusyLineId(null);
    }
  };

  const completeStore = async (store: SegregationStore, reason?: string) => {
    setError(null);
    setErrorLineId(null);
    setCompleting(true);
    try {
      await api.request(`/api/v1/segregation/stores/${store.storeId}/complete`, {
        method: 'POST',
        body: buildStoreComplete(date, reason),
      });
      setOverridePrompt(null);
      setOverrideReason('');
      await query.refetch();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Lines still pending: show the server's message and ask for a reason.
        setOverridePrompt(e.message);
      } else {
        setError(e instanceof Error ? e.message : t('somethingWentWrong'));
      }
    } finally {
      setCompleting(false);
    }
  };

  // Fill packed quantities for every item in the store, then mark it done, in
  // one action: confirm each line at the typed quantity, then complete the
  // store. A 409 on completion (lines the server still counts pending) surfaces
  // the override-reason prompt exactly as the single-complete path does.
  const saveAllAndComplete = async (store: SegregationStore, lines: SegregationLine[], reason?: string) => {
    setError(null);
    setErrorLineId(null);
    setSavingAll(true);
    try {
      for (const line of lines) {
        const typed = qtyByLine[line.id] ?? String(line.confirmedQty ?? line.packedQty);
        await api.request(`/api/v1/segregation/lines/${line.id}`, {
          method: 'PATCH',
          body: { confirmedQty: typed },
        });
      }
      await api.request(`/api/v1/segregation/stores/${store.storeId}/complete`, {
        method: 'POST',
        body: buildStoreComplete(date, reason),
      });
      setOverridePrompt(null);
      setOverrideReason('');
      await query.refetch();
      closeStore();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setOverridePrompt(e.message);
      } else {
        setError(e instanceof Error ? e.message : t('somethingWentWrong'));
      }
    } finally {
      setSavingAll(false);
    }
  };

  const closeStore = () => {
    setSelectedStoreId(null);
    setAdjustingLineId(null);
    setQtyByLine({});
    setOverridePrompt(null);
    setOverrideReason('');
    setError(null);
    setErrorLineId(null);
  };

  if (selected) {
    // Only items that were actually packed (in full or in part) are segregated;
    // an item nobody packed a single unit of has nothing to load, so it is left
    // off the list entirely.
    const detailLines = selected.lines.filter((l) => qtyOf(l.packedQty) > 0);

    const renderLine = ({ item: line }: { item: SegregationLine }) => {
      const confirmed = line.status === 'confirmed';
      const value = qtyByLine[line.id] ?? String(line.confirmedQty ?? line.packedQty);
      const unit = line.baseUom ?? t('kg');
      return (
        <View style={styles.lineRow} testID={`seg-line-${line.id}`}>
          <View style={styles.lineMain}>
            <Text style={styles.lineName}>{itemName(line)}</Text>
            <Text style={styles.lineMeta}>
              {t('required')} {line.poQty} {unit}
            </Text>
            {readOnly ? (
              <Text style={styles.lineMeta}>
                {t('packed')} {line.packedQty} {unit}
                {line.confirmedQty != null ? ` · ${t('confirmedLabel')} ${line.confirmedQty} ${unit}` : ''}
              </Text>
            ) : (
              <FieldInput
                label={`${t('packed')} (${unit})`}
                value={value}
                onChangeText={(txt) => setQtyByLine((m) => ({ ...m, [line.id]: txt }))}
                keyboardType="decimal-pad"
                testID={`seg-packed-input-${line.id}`}
              />
            )}
            {confirmed ? (
              <View style={styles.lineChips}>
                <StatusChip label={t('confirmedLabel')} tone="success" />
              </View>
            ) : null}
            {errorLineId === line.id && error ? (
              <Text style={styles.lineError} testID={`seg-line-error-${line.id}`}>
                {error}
              </Text>
            ) : null}
          </View>
        </View>
      );
    };

    return (
      <View style={styles.container}>
        <View style={styles.stepHeader}>
          <Pressable accessibilityRole="button" onPress={closeStore} style={styles.backButton} testID="seg-back">
            <Text style={styles.backText}>‹ {t('back')}</Text>
          </Pressable>
          <StatusChip
            {...completionChip(
              selected.complete,
              detailLines.filter((l) => l.status !== 'confirmed').length,
              t,
            )}
          />
        </View>
        <Text style={styles.storeTitle}>{selected.storeCode}</Text>
        <FlatList
          data={orderedLines(detailLines)}
          keyExtractor={(line) => line.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void query.refetch()}
              tintColor={colors.brand}
            />
          }
          ListEmptyComponent={<Text style={styles.emptyText}>{t('nothingToSegregate')}</Text>}
          renderItem={renderLine}
        />
        {!readOnly && !selected.complete ? (
          <View style={styles.footer}>
            {overridePrompt ? (
              <>
                <Text style={styles.overrideText}>{overridePrompt}</Text>
                <FieldInput
                  label={t('overrideReason')}
                  value={overrideReason}
                  onChangeText={setOverrideReason}
                  testID="seg-override-reason"
                />
              </>
            ) : null}
            {error && !errorLineId ? <Text style={styles.errorText}>{error}</Text> : null}
            {/* One action fills packed quantities for every line and marks the
                store done, ready to be picked into a trip. */}
            <BigActionButton
              label={t('saveAndDone')}
              onPress={() =>
                void saveAllAndComplete(selected, detailLines, overridePrompt ? overrideReason.trim() : undefined)
              }
              loading={savingAll}
              disabled={Boolean(overridePrompt) && !overrideReason.trim()}
              testID="seg-save-done"
            />
          </View>
        ) : error && !errorLineId ? (
          <Text style={[styles.errorText, styles.footerError]}>{error}</Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      {query.isError ? (
        <View style={styles.centered}>
          <Text style={styles.errorText}>
            {query.error instanceof Error ? query.error.message : t('somethingWentWrong')}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => void query.refetch()} style={styles.retry}>
            <Text style={styles.retryText}>{t('retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {channelOptions.length > 1 ? (
            <View style={styles.filterBar}>
              <DropdownFilter
                label={t('channel')}
                allLabel={t('allChannels')}
                value={channel}
                options={channelOptions}
                onChange={setChannel}
                testID="seg-channel-filter"
              />
            </View>
          ) : null}
          <FlatList
          data={visibleStores}
          keyExtractor={(store) => store.storeId}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void query.refetch()}
              tintColor={colors.brand}
            />
          }
          ListEmptyComponent={
            <Text style={styles.emptyText}>
              {query.isPending ? t('loading') : t('nothingToSegregate')}
            </Text>
          }
          renderItem={({ item: store }) => {
            const pending = store.lines.filter((line) => line.status !== 'confirmed').length;
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => setSelectedStoreId(store.storeId)}
                style={({ pressed }) => [styles.storeCard, pressed && styles.storeCardPressed]}
                testID={`seg-store-${store.storeId}`}
              >
                <View style={styles.lineMain}>
                  <Text style={styles.storeName}>{store.storeCode}</Text>
                  <Text style={styles.lineMeta}>
                    {store.lines.length} · {t('statusPending')}: {pending}
                  </Text>
                </View>
                <StatusChip {...completionChip(store.complete, pending, t)} />
              </Pressable>
            );
          }}
        />
        </>
      )}
    </View>
  );
}

function SmallButton({
  label,
  onPress,
  disabled,
  subtle,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  subtle?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [
        styles.smallButton,
        subtle && styles.smallButtonSubtle,
        pressed && !disabled && styles.smallButtonPressed,
        disabled && styles.smallButtonDisabled,
      ]}
      testID={testID}
    >
      <Text style={[styles.smallButtonText, subtle && styles.smallButtonTextSubtle]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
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
  storeTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  filterBar: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  storeCard: {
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
  storeCardPressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  storeName: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lineRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  lineMain: {
    flex: 1,
    gap: spacing.xs,
  },
  lineName: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lineMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  lineChips: {
    flexDirection: 'row',
    gap: spacing.xs,
    flexWrap: 'wrap',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  adjustBox: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  smallButton: {
    minHeight: touch.minTarget,
    minWidth: touch.minTarget * 2,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  smallButtonSubtle: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.brand,
  },
  smallButtonPressed: {
    backgroundColor: colors.brandDark,
  },
  smallButtonDisabled: {
    opacity: 0.5,
  },
  smallButtonText: {
    color: colors.textOnBrand,
    fontSize: typography.body,
    fontWeight: '700',
  },
  smallButtonTextSubtle: {
    color: colors.brand,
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
  lineError: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.danger,
    marginTop: spacing.xs,
  },
  errorText: {
    fontSize: typography.body,
    color: colors.danger,
    fontWeight: '600',
  },
  footerError: {
    padding: spacing.md,
  },
  overrideText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.warning,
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
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});

export default SegregationScreen;
