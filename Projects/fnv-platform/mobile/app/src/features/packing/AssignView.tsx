import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type {
  AssignableLine,
  AssignableResponse,
  AssignResponse,
  Channel,
  ChannelsResponse,
  GeneratePlanResponse,
  PackingWorkersResponse,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { DropdownFilter } from '../../core/ui/DropdownFilter';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';

type Sort = 'az' | 'qty' | 'category';

/**
 * Supervisor Assign screen. Pick a packer, filter the day's pooled work by
 * channel/category and sort it, multi-select items and hand them over. A work
 * order bound to another packer is shown but locked — one order never splits
 * across two packers. Generation (the pool) still lives here so the supervisor
 * never has to leave the floor.
 */
export function AssignView() {
  const { t } = useLanguage();
  const api = useApiClient();
  const { date } = useFulfilmentDate();

  const [packerId, setPackerId] = useState<string | null>(null);
  const [channel, setChannel] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('az');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [generating, setGenerating] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const packersQuery = useQuery({
    queryKey: ['packing-workers'],
    queryFn: () => api.request<PackingWorkersResponse>('/api/v1/packing/workers'),
  });
  const packers = useMemo(
    () => (packersQuery.data?.workers ?? []).filter((w) => w.role.toLowerCase() === 'packer'),
    [packersQuery.data],
  );

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api.request<ChannelsResponse>('/api/v1/channels'),
  });
  const channels: Channel[] = channelsQuery.data?.channels ?? [];

  const feedQuery = useQuery({
    queryKey: ['packing-assignable', date, channel, category, sort],
    queryFn: () => {
      const params = new URLSearchParams({ date, sort });
      if (channel) params.set('channel', channel);
      if (category) params.set('category', category);
      return api.request<AssignableResponse>(`/api/v1/packing/assignable?${params.toString()}`);
    },
  });
  const lines = feedQuery.data?.lines ?? [];

  // Category chips come from what the feed actually contains, so a supervisor
  // only ever sees categories they can act on.
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const l of lines) seen.add(l.category);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [lines]);

  // A line can be handed to the chosen packer unless it is already on a packer,
  // or its order is bound to someone else.
  const canSelect = (l: AssignableLine): boolean => {
    if (!packerId) return false;
    if (l.assignedPackerId) return false;
    if (l.woPackerId && l.woPackerId !== packerId) return false;
    return true;
  };

  const toggle = (l: AssignableLine) => {
    if (!canSelect(l)) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(l.lineId)) next.delete(l.lineId);
      else next.add(l.lineId);
      return next;
    });
  };

  const onAssign = async () => {
    if (!packerId || selected.size === 0) return;
    setError(null);
    setBanner(null);
    try {
      const res = await api.request<AssignResponse>('/api/v1/packing/assign', {
        method: 'POST',
        body: { packerId, lineIds: [...selected] },
      });
      const name = packers.find((p) => p.id === packerId)?.name ?? '';
      setBanner(`${res.assigned} ${t('itemsAssignedTo')} ${name}`);
      setSelected(new Set());
      await feedQuery.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    }
  };

  const onGenerate = async () => {
    setError(null);
    setBanner(null);
    setGenerating(true);
    try {
      const res = await api.request<GeneratePlanResponse>(`/api/v1/packing/generate?date=${date}`, {
        method: 'POST',
      });
      setBanner(
        res.created > 0
          ? `${res.created} ${t('linesLabel')} · ${res.workOrders} ${t('workOrders')}`
          : (res.message ?? t('nothingToAssign')),
      );
      await feedQuery.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setGenerating(false);
    }
  };

  const renderLine = ({ item: l }: { item: AssignableLine }) => {
    const selectable = canSelect(l);
    const checked = selected.has(l.lineId);
    const lockedElsewhere = !!l.woPackerId && l.woPackerId !== packerId;
    return (
      <Pressable
        onPress={() => toggle(l)}
        disabled={!selectable}
        style={[styles.line, checked && styles.lineChecked, !selectable && styles.lineDisabled]}
        testID={`assignable-${l.lineId}`}
      >
        <View style={[styles.checkbox, checked && styles.checkboxOn]}>
          {checked ? <Text style={styles.checkmark}>✓</Text> : null}
        </View>
        <View style={styles.lineMain}>
          <Text style={styles.lineName}>{l.itemName}</Text>
          <Text style={styles.lineMeta}>
            {l.targetQty} {l.baseUom} · {t('gradeLabel')} {l.grade} · {l.category}
            {l.channelName ? ` · ${l.channelName}` : ''}
            {l.storeCode ? ` · ${l.storeCode}` : ''}
          </Text>
        </View>
        {l.assignedPackerName ? (
          <StatusChip label={l.assignedPackerName} tone="neutral" />
        ) : lockedElsewhere ? (
          <StatusChip label={t('lockedOtherPacker')} tone="danger" />
        ) : null}
      </Pressable>
    );
  };

  const chip = (label: string, active: boolean, onPress: () => void, key: string) => (
    <Pressable
      key={key}
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}
      accessibilityRole="button"
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );

  const selectedPackerName = packers.find((p) => p.id === packerId)?.name ?? '';

  // Step 1 — choose a packer. The list of packers is the whole screen until one
  // is picked; only then do the filters and the items to hand over appear.
  if (!packerId) {
    return (
      <View style={styles.container}>
        <FulfilmentDateBar />
        <Text style={styles.stepTitle}>{t('pickPackerFirst')}</Text>
        {banner ? <Text style={styles.banner}>{banner}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <FlatList
          data={packers}
          keyExtractor={(p) => p.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={<Text style={styles.hint}>{t('noPackers')}</Text>}
          renderItem={({ item: p }) => (
            <Pressable
              onPress={() => setPackerId(p.id)}
              style={styles.packerRow}
              accessibilityRole="button"
              testID={`packer-${p.id}`}
            >
              <Text style={styles.packerName}>{p.name}</Text>
              <Text style={styles.packerCaret}>›</Text>
            </Pressable>
          )}
        />
        <View style={styles.footer}>
          <BigActionButton
            label={t('generateFromOrders')}
            onPress={() => void onGenerate()}
            loading={generating}
            testID="generate-plan"
          />
        </View>
      </View>
    );
  }

  // Step 2 — filter the pool and hand items to the chosen packer.
  return (
    <View style={styles.container}>
      <FulfilmentDateBar />

      <Pressable
        onPress={() => {
          setPackerId(null);
          setSelected(new Set());
        }}
        style={styles.backRow}
        accessibilityRole="button"
        testID="assign-back"
      >
        <Text style={styles.backCaret}>‹</Text>
        <Text style={styles.backName}>{selectedPackerName}</Text>
        <Text style={styles.backChange}>{t('changePacker')}</Text>
      </Pressable>

      {/* Filters: channel + category dropdowns, and a sort toggle */}
      <View style={styles.filters}>
        <View style={styles.filterRow}>
          <View style={styles.filterCol}>
            <DropdownFilter
              label={t('channel')}
              allLabel={t('allChannels')}
              value={channel}
              options={channels.map((c) => c.id)}
              optionLabel={(id) => channels.find((c) => c.id === id)?.name ?? id}
              onChange={setChannel}
              testID="assign-filter-channel"
            />
          </View>
          {categories.length > 0 ? (
            <View style={styles.filterCol}>
              <DropdownFilter
                label={t('category')}
                allLabel={t('allCategories')}
                value={category}
                options={categories}
                onChange={setCategory}
                testID="assign-filter-category"
              />
            </View>
          ) : null}
        </View>
        <View style={styles.chipStrip}>
          {(['az', 'qty'] as Sort[]).map((s) =>
            chip(s === 'az' ? t('sortAZ') : t('sortQty'), sort === s, () => setSort(s), s),
          )}
        </View>
      </View>

      {banner ? <Text style={styles.banner}>{banner}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        data={lines}
        keyExtractor={(l) => l.lineId}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={feedQuery.isRefetching}
            onRefresh={() => void feedQuery.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <Text style={styles.emptyText}>{feedQuery.isPending ? t('loading') : t('nothingToAssign')}</Text>
        }
        renderItem={renderLine}
      />

      <View style={styles.footer}>
        <BigActionButton
          label={`${t('assignSelected')} (${selected.size})`}
          onPress={() => void onAssign()}
          disabled={selected.size === 0}
          testID="assign-selected"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  stepTitle: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
  },
  packerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    minHeight: touch.minTarget * 1.3,
  },
  packerName: { fontSize: typography.title, fontWeight: '700', color: colors.textPrimary },
  packerCaret: { fontSize: typography.title, color: colors.brand },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  backCaret: { fontSize: typography.title, color: colors.brand, fontWeight: '700' },
  backName: { fontSize: typography.title, fontWeight: '700', color: colors.textPrimary, flex: 1 },
  backChange: { fontSize: typography.body, color: colors.brand, fontWeight: '600' },
  pickerRow: {
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  filters: {
    paddingVertical: spacing.xs,
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  filterRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  filterCol: { flex: 1 },
  chipStrip: {
    flexDirection: 'row',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill ?? radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    minHeight: touch.minTarget * 0.7,
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { fontSize: typography.body, color: colors.textPrimary },
  chipTextActive: { color: colors.surface, fontWeight: '700' },
  banner: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },
  error: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.danger,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },
  hint: {
    fontSize: typography.body,
    color: colors.textSecondary,
    padding: spacing.md,
  },
  list: { padding: spacing.md, gap: spacing.sm, flexGrow: 1 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    minHeight: touch.minTarget,
  },
  lineChecked: { borderColor: colors.brand, borderWidth: 2 },
  lineDisabled: { opacity: 0.55 },
  checkbox: {
    width: 26,
    height: 26,
    borderRadius: radius.sm ?? 6,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  checkmark: { color: colors.surface, fontWeight: '900', fontSize: 16 },
  lineMain: { flex: 1, gap: spacing.xs },
  lineName: { fontSize: typography.title, fontWeight: '700', color: colors.textPrimary },
  lineMeta: { fontSize: typography.body, color: colors.textSecondary },
  emptyText: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
  footer: {
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});

export default AssignView;
