import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type {
  BoardWorker,
  GeneratePlanResponse,
  PackingBoardResponse,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { todayISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import NewWorkOrderView from './NewWorkOrderView';

/**
 * Supervisor live board: per-worker target vs packed, open lines, at-risk
 * highlighted. Pull-to-refresh; "New work order" opens the creation flow.
 */
export function BoardView() {
  const { t } = useLanguage();
  const api = useApiClient();
  const { date } = useFulfilmentDate();
  const [creating, setCreating] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genResult, setGenResult] = useState<GeneratePlanResponse | null>(null);
  const [genError, setGenError] = useState<string | null>(null);

  /**
   * Builds the whole day's packing plan from the imported orders and the graded
   * stock on hand — the same button the admin panel has. It lives here too so a
   * supervisor never has to leave the floor and open a laptop to start packing.
   * Re-running is safe: the generator subtracts work already assigned and only
   * tops up the shortfall.
   */
  const onGenerate = async () => {
    setGenError(null);
    setGenResult(null);
    setGenerating(true);
    try {
      const res = await api.request<GeneratePlanResponse>(
        `/api/v1/packing/generate?date=${date}`,
        { method: 'POST' },
      );
      setGenResult(res);
      await query.refetch();
    } catch (e) {
      setGenError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setGenerating(false);
    }
  };

  const query = useQuery({
    queryKey: ['packing-board', date],
    queryFn: () => api.request<PackingBoardResponse>(`/api/v1/packing/board?date=${date}`),
  });

  if (creating) {
    return (
      <NewWorkOrderView
        onClose={() => {
          setCreating(false);
          void query.refetch();
        }}
      />
    );
  }

  // A worker's target sums across every item allotted to them, so it only has a
  // unit when the whole day shares one. A mixed day gets the neutral "units":
  // a total spanning kg and pieces is not a quantity in either.
  const bases = query.data?.bases ?? [];
  const boardUnit = bases.length === 1 ? bases[0] : t('units');

  const renderWorker = ({ item: worker }: { item: BoardWorker }) => (
    <View
      style={[styles.workerRow, worker.atRisk && styles.workerAtRisk]}
      testID={`board-worker-${worker.userId}`}
    >
      <View style={styles.workerMain}>
        <Text style={styles.workerName}>{worker.name}</Text>
        <Text style={styles.workerMeta}>
          {t('target')} {worker.target} {boardUnit} · {t('packed')} {worker.packed} {boardUnit} ·{' '}
          {t('openLines')} {worker.openLines}
        </Text>
      </View>
      {worker.atRisk ? <StatusChip label={t('atRisk')} tone="danger" testID={`at-risk-${worker.userId}`} /> : null}
    </View>
  );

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
        <FlatList
          data={query.data?.workers ?? []}
          keyExtractor={(worker) => worker.userId}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void query.refetch()}
              tintColor={colors.brand}
            />
          }
          ListEmptyComponent={
            <Text style={styles.emptyText}>{query.isPending ? t('loading') : '—'}</Text>
          }
          renderItem={renderWorker}
        />
      )}
      <View style={styles.footer}>
        {genResult ? (
          <Text style={styles.genResult} testID="generate-result">
            {genResult.created > 0
              ? `${genResult.created} ${t('linesLabel')} · ${genResult.workOrders} ${t('workOrders')}` +
                (genResult.skipped.length > 0
                  ? ` · ${genResult.skipped.length} ${t('skippedNoStock')}`
                  : '')
              : (genResult.message ?? t('nothingToAssign'))}
          </Text>
        ) : null}
        {genError ? <Text style={styles.genError}>{genError}</Text> : null}
        <BigActionButton
          label={t('generateFromOrders')}
          onPress={() => void onGenerate()}
          loading={generating}
          testID="generate-plan"
        />
        <BigActionButton label={t('newWorkOrder')} onPress={() => setCreating(true)} testID="new-work-order" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  genResult: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  genError: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.danger,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  workerRow: {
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
  workerAtRisk: {
    borderColor: colors.danger,
    borderWidth: 2,
    backgroundColor: '#FDF3F2',
  },
  workerMain: {
    flex: 1,
    gap: spacing.xs,
  },
  workerName: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  workerMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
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
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});

export default BoardView;
