import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { WorkOrderLine, WorkOrdersResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { StatusChip, type StatusTone } from '../../core/ui/StatusChip';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { channelTotals, filterByChannel } from './channelTotals';
import { buildArticles, type PackArticle } from './articles';
import { isPackView, packSizeLabel, toPacks } from './packMath';
import { DropdownFilter } from '../../core/ui/DropdownFilter';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import type { TranslationKey } from '../../core/i18n/translations';
import PackingLineView from './PackingLineView';

// Keyed on the backend's real enum (see WorkOrderLineStatus). Every value must
// be present: a missing key renders a blank chip with an undefined tone.
export const LINE_STATUS_KEY: Record<WorkOrderLine['status'], TranslationKey> = {
  assigned: 'statusPending',
  in_progress: 'statusInProgress',
  packed: 'statusPacked',
  labeled: 'statusLabeled',
  segregated: 'statusSegregated',
  cancelled: 'statusCancelled',
};

const LINE_STATUS_TONE: Record<WorkOrderLine['status'], StatusTone> = {
  assigned: 'neutral',
  in_progress: 'info',
  packed: 'success',
  labeled: 'success',
  segregated: 'success',
  cancelled: 'neutral',
};

/**
 * Packing list, compiled by channel-article: one row per item on a channel at a
 * pack size, summed across every store that ordered it, read in packs. Tapping
 * opens the packing entry for that store's line, or a store picker when the
 * article spans more than one store.
 */
export function WorkOrdersView({
  scopeUserId,
}: {
  /** When set (packer), only orders assigned to this user are shown. */
  scopeUserId: string | null;
  /** Accepted for call-site compatibility; the compiled list has no per-row
   *  assignee, since one article can span lines held by different packers. */
  showAssignee?: boolean;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { date } = useFulfilmentDate();

  const query = useQuery({
    queryKey: ['work-orders', date],
    queryFn: () => api.request<WorkOrdersResponse>(`/api/v1/work-orders?date=${date}`),
  });

  // The article being packed — one item on a channel at a pack size, compiled
  // across every store that ordered it. Packing it records all its store lines
  // at once (the detail screen fans the figures out); the packer never picks a
  // store, that split is confirmed later in Dispatch.
  const [selected, setSelected] = useState<PackArticle | null>(null);

  const openArticle = (art: PackArticle) => setSelected(art);

  const lineDetail = selected ? (
    <Modal visible animationType="slide" onRequestClose={() => setSelected(null)}>
      <PackingLineView
        article={selected}
        onClose={() => {
          setSelected(null);
          void query.refetch();
        }}
      />
    </Modal>
  ) : null;

  const rawOrders = (query.data?.workOrders ?? []).filter(
    (order) => !scopeUserId || order.assignedUserId === scopeUserId,
  );

  /**
   * A packer can be assigned to more than one marketplace (packer_channels), and
   * their list then mixes Blinkit and Flipkart lines with nothing saying which
   * is which or how much of each is left. The totals answer "how much have I
   * got today", the chips answer "let me do one channel at a time".
   *
   * Shown only when there IS more than one channel in the day's work — a single
   * chip reading "Blinkit" is a control that cannot do anything.
   */
  const [channel, setChannel] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);

  const totals = useMemo(
    () => channelTotals(rawOrders, t('unassignedChannel')),
    [rawOrders, t],
  );
  const channelNames = useMemo(() => totals.map((v) => v.channel), [totals]);

  // The categories present in the day's work, so the dropdown only offers ones
  // that can actually filter something.
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const o of rawOrders) for (const l of o.lines) if (l.category) seen.add(l.category);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [rawOrders]);

  const articles = useMemo(() => {
    let list = filterByChannel(rawOrders, channel);
    if (category) {
      list = list
        .map((o) => ({ ...o, lines: o.lines.filter((l) => l.category === category) }))
        .filter((o) => o.lines.length > 0);
    }
    return buildArticles(list, t('unassignedChannel'));
  }, [rawOrders, channel, category, t]);

  // Show the filter bar whenever there is work to filter. Even a single channel
  // or category is offered, because the supervisor asked for the controls to be
  // present on this screen, not to appear only once the data happens to vary.
  const showFilters = rawOrders.length > 0;
  const showChannel = channelNames.length > 0;
  const showCategory = categories.length > 0;

  // The article name is the item name (bilingual) plus its pack size, so the
  // packer sees the SKU as ordered ("French Beans · 265 g"), not a bare kg item.
  const articleTitle = (art: PackArticle) => {
    const size = packSizeLabel(art);
    return size ? `${bilingualName(art, lang)} · ${size}` : bilingualName(art, lang);
  };

  // A line's quantity read as the store ordered it: packs when the item is
  // packed, its own base unit otherwise. `art` may be an article or a line —
  // both carry the pack fields packMath needs.
  const unitOf = (a: PackArticle | WorkOrderLine) => (isPackView(a) ? t('packs') : (a.baseUom ?? t('kg')));

  const renderArticle = ({ item: art }: { item: PackArticle }) => {
    const target = toPacks(art.targetQty, art);
    const packed = toPacks(art.packedQty, art);
    const ratio = target > 0 ? Math.min(1, packed / target) : 0;
    const unitLabel = unitOf(art);
    const missingPackWeight = art.uomMode === 'pack' && !isPackView(art);
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => openArticle(art)}
        style={({ pressed }) => [styles.lineRow, pressed && styles.lineRowPressed]}
        testID={`wo-article-${art.key}`}
      >
        <View style={styles.lineMain}>
          <Text style={styles.lineName}>{articleTitle(art)}</Text>
          <Text style={styles.lineMeta}>
            {packed} / {target} {unitLabel}
            {art.channelName ? ` · ${art.channelName}` : ''}
            {art.storeCount > 1 ? ` · ${art.storeCount} ${t('storesLabel')}` : ''}
          </Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${ratio * 100}%` }]} />
          </View>
          <View style={styles.lineChips}>
            {missingPackWeight ? <StatusChip label={t('packWeightMissing')} tone="warning" /> : null}
            <StatusChip label={`${t('grade')} ${art.grade}`} tone="info" />
            <StatusChip label={t(LINE_STATUS_KEY[art.status])} tone={LINE_STATUS_TONE[art.status]} />
          </View>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      {lineDetail}
      <FulfilmentDateBar />
      {showFilters ? (
        <View style={styles.filterBar}>
          {showChannel ? (
            <View style={styles.filterCol}>
              <DropdownFilter
                label={t('channel')}
                allLabel={t('allChannels')}
                value={channel}
                options={channelNames}
                onChange={setChannel}
                testID="filter-channel"
              />
            </View>
          ) : null}
          {showCategory ? (
            <View style={styles.filterCol}>
              <DropdownFilter
                label={t('category')}
                allLabel={t('allCategories')}
                value={category}
                options={categories}
                onChange={setCategory}
                testID="filter-category"
              />
            </View>
          ) : null}
        </View>
      ) : null}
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
          data={articles}
          keyExtractor={(art) => art.key}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => void query.refetch()}
              tintColor={colors.brand}
            />
          }
          ListEmptyComponent={
            <ListPlaceholder query={query} empty={t('noWorkOrders')} />
          }
          renderItem={renderArticle}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  filterBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  filterCol: {
    flex: 1,
  },
  channelBar: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  channelTotal: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  channelChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  channelChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    minHeight: touch.minTarget * 0.7,
    justifyContent: 'center',
  },
  channelChipOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  channelChipText: { fontSize: typography.body, color: colors.textSecondary, fontWeight: '600' },
  channelChipTextOn: { color: '#FFFFFF' },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  orderCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.sm,
    gap: spacing.sm,
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingTop: spacing.lg,
  },
  pickerTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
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
  assignee: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textSecondary,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.xs,
  },
  lineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.5,
  },
  lineRowPressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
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
  progressTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
  },
  lineChips: {
    flexDirection: 'row',
    gap: spacing.xs,
    flexWrap: 'wrap',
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
});

export default WorkOrdersView;
