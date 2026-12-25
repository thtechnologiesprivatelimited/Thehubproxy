import { useQuery } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ProgressResponse, ProgressRow } from '../../core/api/contracts';
import { categoryOf, groupBuyList, needsExpanding, remainingSummary } from './groupBuyList';
import type { BuyGroup } from './groupBuyList';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { appOutbox } from '../../core/outbox/appOutbox';
import { SyncEngine } from '../../core/outbox/SyncEngine';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { DropdownFilter } from '../../core/ui/DropdownFilter';
import { FieldInput } from '../../core/ui/FieldInput';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { qtyOf } from '../../core/util/number';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import NewPurchaseView from './NewPurchaseView';

/**
 * B3 flagship: the mandi-morning purchases flow. Lands on today's buying
 * progress; "New purchase" opens the vendor → lines → payment entry flow.
 */
export function PurchasesScreen() {
  const [view, setView] = useState<'progress' | 'new'>('progress');
  // Tapping a row on the buying list starts that item's purchase directly.
  // The list already says what to buy; making the buyer then search for it
  // again among every item in the catalogue was the slowest part of the trip.
  const [startWith, setStartWith] = useState<ProgressRow | null>(null);

  if (view === 'new') {
    return (
      <NewPurchaseView
        startWithItem={startWith}
        onClose={() => {
          setStartWith(null);
          setView('progress');
        }}
      />
    );
  }
  return (
    <ProgressView
      onNewPurchase={() => {
        setStartWith(null);
        setView('new');
      }}
      onBuyItem={(row) => {
        setStartWith(row);
        setView('new');
      }}
    />
  );
}

function ProgressView({
  onNewPurchase,
  onBuyItem,
}: {
  onNewPurchase: () => void;
  onBuyItem: (row: ProgressRow) => void;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const engine = useMemo(() => new SyncEngine(appOutbox, api), [api]);
  const { date } = useFulfilmentDate();

  const query = useQuery({
    queryKey: ['purchase-progress', date],
    queryFn: () => api.request<ProgressResponse>(`/api/v1/purchases/progress?date=${date}`),
  });

  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [search, setSearch] = useState('');
  // Which part of the mandi the buyer is standing in. null = everything.
  const [category, setCategory] = useState<string | null>(null);

  const refreshPending = useCallback(async () => {
    const ops = await appOutbox.all();
    setPendingCount(ops.filter((op) => op.state === 'queued' || op.state === 'syncing').length);
  }, []);

  useEffect(() => {
    void refreshPending();
  }, [refreshPending]);

  const onRefresh = useCallback(() => {
    void refreshPending();
    void query.refetch();
  }, [query, refreshPending]);

  const onSyncNow = useCallback(async () => {
    setSyncing(true);
    try {
      await engine.drain();
    } finally {
      setSyncing(false);
      await refreshPending();
      await query.refetch();
    }
  }, [engine, query, refreshPending]);

  // The buying list is worked top-down at the mandi, so a finished item must
  // get out of the way: still-to-buy floats up, done sinks. Stable within each
  // group, so the order the buyer memorised does not reshuffle under them.
  // Sorting on the raw field would order "10" before "9" — these are strings.
  // One entry per PRODUCT, with a line per unit inside it. The server sends a
  // row per (item, unit), which arrived here as two rows both called "Banana"
  // — and, because the list keyed on itemId alone, sharing a React key.
  const rows = useMemo(() => groupBuyList(query.data?.progress ?? []), [query.data]);

  // Which multi-unit products the buyer has opened.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // A day's list runs to ~150 items. Without a count the buyer has no idea how
  // far through the morning they are without scrolling the whole thing, and no
  // way to reach one item when a vendor quotes a rate on it.
  // Counted in PRODUCTS, matching what the list now shows. Counting rows made
  // an item bought in two units read as two jobs, so "0/15 done" disagreed with
  // the number of cards on screen.
  const summary = useMemo(() => {
    const done = rows.filter((g) => g.done).length;
    return { total: rows.length, done, left: rows.length - done };
  }, [rows]);

  /**
   * The categories actually present in today's list, not every category the
   * catalogue defines. A chip for "Flower" on a day with no flowers is a filter
   * that can only produce an empty screen.
   */
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const g of rows) {
      const c = categoryOf(g);
      if (c) seen.add(c);
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((g) => {
      if (category !== null && categoryOf(g) !== category) return false;
      if (!q) return true;
      return g.nameEn.toLowerCase().includes(q) || (g.nameHi ?? '').toLowerCase().includes(q);
    });
  }, [rows, search, category]);

  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      <View style={styles.summaryRow}>
        <Text style={styles.summaryText} testID="buy-summary">
          {summary.left} {t('leftToBuy')} · {summary.done}/{summary.total} {t('done').toLowerCase()}
        </Text>
      </View>
      <View style={styles.searchRow}>
        <FieldInput
          label={t('searchItem')}
          value={search}
          onChangeText={setSearch}
          testID="buy-search"
        />
      </View>
      {categories.length > 1 ? (
        <View style={styles.catRow}>
          <DropdownFilter
            label={t('category')}
            allLabel={t('allCategories')}
            value={category}
            options={categories}
            onChange={setCategory}
            testID="buy-category"
          />
        </View>
      ) : null}
      {pendingCount > 0 ? (
        <View style={styles.syncBanner}>
          <Text style={styles.syncText}>
            {pendingCount} {t('waitingToSync')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={syncing ? undefined : () => void onSyncNow()}
            style={({ pressed }) => [styles.syncButton, pressed && styles.syncButtonPressed]}
            testID="sync-now"
          >
            <Text style={styles.syncButtonText}>{syncing ? '…' : t('syncNow')}</Text>
          </Pressable>
        </View>
      ) : null}

      {query.isError ? (
        <View style={styles.centered}>
          <Text style={styles.errorText}>
            {query.error instanceof Error ? query.error.message : t('somethingWentWrong')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void query.refetch()}
            style={styles.retry}
          >
            <Text style={styles.retryText}>{t('retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={visibleRows}
          keyExtractor={(g) => g.itemId}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={onRefresh}
              tintColor={colors.brand}
            />
          }
          ListEmptyComponent={
            <View style={styles.centered}>
              <Text style={styles.emptyText}>
                {query.isPending
                  ? t('loading')
                  : /* An unreleased day and a day with nothing to buy are both
                       an empty list, and telling them apart matters: one means
                       go home, the other means wait. Saying "nothing required"
                       to a buyer whose list simply has not been released yet
                       is how somebody skips a mandi run. */
                    query.data?.released === false
                    ? t('listNotReleased')
                    : t('nothingRequiredToday')}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <BuyGroupView
              group={item}
              lang={lang}
              expanded={!!expanded[item.itemId]}
              onToggle={() => setExpanded((e) => ({ ...e, [item.itemId]: !e[item.itemId] }))}
              onBuyUnit={onBuyItem}
            />
          )}
        />
      )}

      <View style={styles.footer}>
        <BigActionButton label={t('newPurchase')} onPress={onNewPurchase} testID="new-purchase" />
      </View>
    </View>
  );
}

/**
 * One product on the buying list.
 *
 * A product bought in a single unit — most of them — behaves exactly as it
 * always did: one card, tap to buy. A product bought in several opens instead,
 * showing a line per unit that can each be bought independently, because "3
 * pieces" and "2 kg" of the same banana are two separate errands at the mandi.
 *
 * The card never shows a combined figure. Adding three pieces to two kilos
 * gives five of nothing, and a number that looks precise and means nothing is
 * worse on a buyer's phone than no number at all.
 */
function BuyGroupView({
  group,
  lang,
  expanded,
  onToggle,
  onBuyUnit,
}: {
  group: BuyGroup;
  lang: 'en' | 'hi';
  expanded: boolean;
  onToggle: () => void;
  onBuyUnit: (row: ProgressRow) => void;
}) {
  const { t } = useLanguage();

  if (!needsExpanding(group)) {
    const only = group.units[0];
    return <ProgressRowView row={only} lang={lang} onPress={() => onBuyUnit(only)} />;
  }

  const name = lang === 'hi' ? group.nameHi : group.nameEn;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${group.units.length} units`}
        onPress={onToggle}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        testID={`progress-${group.itemId}`}
      >
        <View style={styles.rowMain}>
          <Text style={styles.rowName}>{name}</Text>
          <Text style={styles.rowMeta}>
            {group.done
              ? `${group.units.length} ${t('units')} · ${t('buyingDone')}`
              : `${t('remaining')} ${remainingSummary(group)}`}
          </Text>
        </View>
        <View
          style={[styles.remainingBox, group.done ? styles.remainingDone : styles.remainingOpen]}
        >
          <Text
            style={[
              styles.remainingValue,
              group.done ? styles.remainingValueDone : styles.remainingValueOpen,
            ]}
          >
            {group.done ? '✓' : expanded ? '▾' : '▸'}
          </Text>
          <Text
            style={[
              styles.remainingLabel,
              group.done ? styles.remainingValueDone : styles.remainingValueOpen,
            ]}
          >
            {group.units.length} {t('units')}
          </Text>
        </View>
      </Pressable>

      {expanded
        ? group.units.map((u) => (
            <View key={`${group.itemId}/${u.baseUom}`} style={styles.unitRow}>
              <ProgressRowView row={u} lang={lang} onPress={() => onBuyUnit(u)} />
            </View>
          ))
        : null}
    </View>
  );
}

function ProgressRowView({
  row,
  lang,
  onPress,
}: {
  row: ProgressRow;
  lang: 'en' | 'hi';
  onPress: () => void;
}) {
  const { t } = useLanguage();
  const open = qtyOf(row.remaining) > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Buy ${row.nameEn}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      testID={`progress-${row.itemId}`}
    >
      {/* Two lines and a figure. Ordered, purchased and the suggestion all
          live on the item screen one tap away; carrying them here made each
          card four lines tall, so a 130-item list showed two at a time and the
          buyer scrolled the whole mandi run.

          The figure is labelled "to buy", not just left as a number. It is the
          suggestion and is ALREADY net of stock — a bare number above an "in
          stock" line is what previously had buyers deducting the same stock a
          second time. */}
      <View style={styles.rowMain}>
        <Text style={styles.rowName} numberOfLines={1}>
          {lang === 'hi' ? row.nameHi : row.nameEn}
        </Text>
        {/* Always shown, zero included. Hiding the line when there is no stock
            makes "you have none of this" and "this feature is broken" look
            identical on screen.

            Labelled with onHandUom, not baseUom: on this row baseUom is the
            unit being BOUGHT, and stock is held in the item's own. A piece row
            sitting on 40 kg would otherwise read "in stock 40 piece". */}
        <Text style={styles.inStockMeta} numberOfLines={1}>
          {t('inStock')} {row.onHand ?? '0'} {row.onHandUom ?? row.baseUom}
        </Text>
      </View>
      <View style={styles.toBuyBox}>
        <Text style={[styles.toBuyValue, open ? styles.toBuyOpen : styles.toBuyDone]}>
          {open ? row.remaining : '✓'}
        </Text>
        <Text style={[styles.toBuyLabel, open ? styles.toBuyOpen : styles.toBuyDone]}>
          {open ? `${t('toBuy')} ${row.baseUom}` : t('done')}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  inStockMeta: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.brand,
  },
  summaryRow: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  summaryText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  catRow: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs,
  },
  searchRow: {
    paddingHorizontal: spacing.md,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  syncBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    backgroundColor: '#F6EBD4',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  syncText: {
    flexShrink: 1,
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.warning,
  },
  syncButton: {
    minHeight: touch.minTarget,
    minWidth: touch.minTarget * 2,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  syncButtonPressed: {
    backgroundColor: colors.brandDark,
  },
  syncButtonText: {
    color: colors.textOnBrand,
    fontSize: typography.body,
    fontWeight: '700',
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  unitRow: {
    // Inset, so an expanded unit reads as part of the product above it
    // rather than as another product on the list.
    marginLeft: 16,
  },
  rowPressed: { opacity: 0.6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.5,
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
  // Sized so a card is two lines tall and five or six fit on a phone screen.
  toBuyBox: {
    minWidth: 78,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  toBuyValue: {
    fontSize: typography.title,
    fontWeight: '800',
  },
  toBuyLabel: {
    fontSize: typography.caption,
    fontWeight: '600',
  },
  // Red for work still to do — the figure IS the instruction. Green once the
  // line is bought, so a finished row reads as finished at a glance.
  toBuyOpen: { color: colors.danger },
  toBuyDone: { color: colors.success },
  remainingBox: {
    minWidth: touch.minTarget * 1.6,
    borderRadius: radius.md,
    alignItems: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  remainingOpen: {
    backgroundColor: '#F7DFDD',
  },
  remainingDone: {
    backgroundColor: colors.brandLight,
  },
  remainingValue: {
    fontSize: typography.display,
    fontWeight: '700',
  },
  remainingValueOpen: {
    color: colors.danger,
  },
  remainingValueDone: {
    color: colors.success,
  },
  remainingLabel: {
    fontSize: typography.caption,
    fontWeight: '600',
  },
  centered: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  emptyText: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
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

export default PurchasesScreen;
