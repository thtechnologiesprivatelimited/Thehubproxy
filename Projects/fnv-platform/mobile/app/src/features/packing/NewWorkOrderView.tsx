import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type {
  ChannelsResponse,
  CreateWorkOrderResponse,
  Item,
  ItemsResponse,
  PackGrade,
  PackingWorker,
  PackingWorkersResponse,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { todayISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { parsePositive } from '../../core/util/number';

type Step = 'worker' | 'lines' | 'pickItem' | 'editLine' | 'result';

interface DraftLine {
  itemId: string;
  nameEn: string;
  nameHi: string;
  grade: PackGrade;
  /** The item's own unit, so the draft reads in pieces for counted produce.
      Display-only; stripped before the POST. */
  baseUom?: string;
  targetQty: number;
  packCount: number;
  /** Backend expects the channel's uuid on POST /work-orders lines. */
  channelId?: string;
  /** Display-only; stripped before the POST. */
  channelName?: string;
}

/**
 * Supervisor "New work order": pick a worker, then build lines (item, grade
 * A/B, target qty, pack count, optional channel). Store selection is
 * deliberately omitted in mobile v1 — store-scoped allotment happens in the
 * admin panel; the note below the form says so.
 */
export function NewWorkOrderView({ onClose }: { onClose: () => void }) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { date: fulfilmentDate } = useFulfilmentDate();

  const [step, setStep] = useState<Step>('worker');
  const [worker, setWorker] = useState<PackingWorker | null>(null);
  const [lines, setLines] = useState<DraftLine[]>([]);

  // Line editor state.
  const [itemQuery, setItemQuery] = useState('');
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [grade, setGrade] = useState<PackGrade>('A');
  const [targetText, setTargetText] = useState('');
  const [packCount, setPackCount] = useState(10);
  const [channelId, setChannelId] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const workersQuery = useQuery({
    queryKey: ['packing-workers'],
    queryFn: () => api.request<PackingWorkersResponse>('/api/v1/packing/workers'),
    enabled: step === 'worker',
  });
  const itemsQuery = useQuery({
    queryKey: ['items', itemQuery],
    queryFn: () => api.request<ItemsResponse>(`/api/v1/items?q=${encodeURIComponent(itemQuery)}`),
    enabled: step === 'pickItem',
  });
  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api.request<ChannelsResponse>('/api/v1/channels'),
    enabled: step === 'editLine',
  });

  const itemName = (row: { nameEn: string; nameHi?: string }) =>
    lang === 'hi' && row.nameHi ? row.nameHi : row.nameEn;

  const goBack = () => {
    setError(null);
    if (step === 'worker') onClose();
    else if (step === 'lines') setStep('worker');
    else if (step === 'pickItem') setStep('lines');
    else if (step === 'editLine') setStep('pickItem');
  };

  const startLine = (item: Item) => {
    setEditingItem(item);
    setGrade('A');
    setTargetText('');
    setPackCount(10);
    setChannelId('');
    setStep('editLine');
  };

  const addLine = () => {
    if (!editingItem) return;
    const targetQty = parsePositive(targetText);
    if (targetQty === null || packCount <= 0) {
      setError(t('enterValidAmount'));
      return;
    }
    setError(null);
    const channel = (channelsQuery.data?.channels ?? []).find((c) => c.id === channelId);
    setLines((current) => [
      ...current,
      {
        itemId: editingItem.id,
        nameEn: editingItem.nameEn,
        nameHi: editingItem.nameHi,
        baseUom: editingItem.baseUom,
        grade,
        targetQty,
        packCount,
        ...(channel ? { channelId: channel.id, channelName: channel.name } : {}),
      },
    ]);
    setStep('lines');
  };

  const onSave = async () => {
    if (!worker || lines.length === 0) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.request<CreateWorkOrderResponse>('/api/v1/work-orders', {
        method: 'POST',
        body: {
          assignedUserId: worker.id,
          // The field is fulfilmentDate, not date; and targetQty crosses the
          // wire as a STRING. Sending it as a JSON number makes the whole body
          // fail to decode, which surfaces as the generic "assignedUserId and
          // lines are required" — an error that points at the wrong fields.
          fulfilmentDate,
          lines: lines.map(({ nameEn: _en, nameHi: _hi, baseUom: _uom, channelName: _channel, ...line }) => ({
            ...line,
            targetQty: String(line.targetQty),
          })),
        },
      });
      setStep('result');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  if (step === 'result') {
    return (
      <View style={styles.centered}>
        <StatusChip label={t('workOrderSaved')} tone="success" testID="work-order-saved" />
        <View style={styles.fullWidth}>
          <BigActionButton label={t('done')} onPress={onClose} testID="work-order-done" />
        </View>
      </View>
    );
  }

  const header = (
    <View style={styles.stepHeader}>
      <Pressable accessibilityRole="button" onPress={goBack} style={styles.backButton} testID="wo-back">
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      {worker ? <Text style={styles.workerBadge}>{worker.name}</Text> : null}
    </View>
  );

  if (step === 'worker') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.section}>
          <Text style={styles.stepTitle}>{t('selectWorker')}</Text>
        </View>
        <FlatList
          data={workersQuery.data?.workers ?? []}
          keyExtractor={(w) => w.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={styles.emptyText}>{workersQuery.isPending ? t('loading') : '—'}</Text>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setWorker(item);
                setStep('lines');
              }}
              style={({ pressed }) => [styles.pickRow, pressed && styles.pickRowPressed]}
              testID={`worker-${item.id}`}
            >
              <Text style={styles.pickName}>{item.name}</Text>
              <Text style={styles.pickMeta}>{item.role}</Text>
            </Pressable>
          )}
        />
      </View>
    );
  }

  if (step === 'pickItem') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.section}>
          <Text style={styles.stepTitle}>{t('addItem')}</Text>
          <FieldInput label={t('searchItem')} value={itemQuery} onChangeText={setItemQuery} testID="wo-item-search" />
        </View>
        <FlatList
          data={itemsQuery.data?.items ?? []}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.emptyText}>{itemsQuery.isPending ? t('loading') : '—'}</Text>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => startLine(item)}
              style={({ pressed }) => [styles.pickRow, pressed && styles.pickRowPressed]}
              testID={`wo-item-${item.id}`}
            >
              <Text style={styles.pickName}>{itemName(item)}</Text>
              <Text style={styles.pickMeta}>{item.productCode}</Text>
            </Pressable>
          )}
        />
      </View>
    );
  }

  if (step === 'editLine' && editingItem) {
    const channels = channelsQuery.data?.channels ?? [];
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{itemName(editingItem)}</Text>
          <Text style={styles.fieldLabel}>{t('grade')}</Text>
          <Segmented<PackGrade>
            options={[
              { value: 'A', label: `${t('grade')} A` },
              { value: 'B', label: `${t('grade')} B` },
            ]}
            value={grade}
            onChange={setGrade}
            testID="wo-grade"
          />
          <FieldInput
            label={`${t('targetQtyKg')} (${editingItem.baseUom ?? t('kg')})`}
            value={targetText}
            onChangeText={setTargetText}
            keyboardType="decimal-pad"
            testID="wo-target"
          />
          <Stepper label={t('packCount')} value={packCount} onChange={setPackCount} min={1} testID="wo-packs" />
          <Text style={styles.fieldLabel}>{t('channelOptional')}</Text>
          <Segmented<string>
            options={[
              { value: '', label: t('noChannel') },
              ...channels.map((c) => ({ value: c.id, label: c.name })),
            ]}
            value={channelId}
            onChange={setChannelId}
            testID="wo-channel"
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton label={t('addWorkOrderLine')} onPress={addLine} testID="wo-line-add" />
        </ScrollView>
      </View>
    );
  }

  // step === 'lines'
  return (
    <View style={styles.container}>
      {header}
      <FlatList
        data={lines}
        keyExtractor={(_, index) => String(index)}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.emptyText}>—</Text>}
        renderItem={({ item, index }) => (
          <View style={styles.lineRow} testID={`wo-line-${index}`}>
            <View style={styles.lineMain}>
              <Text style={styles.pickName}>{itemName(item)}</Text>
              <Text style={styles.pickMeta}>
                {t('target')} {item.targetQty} {item.baseUom ?? t('kg')} · {t('packCount')}{' '}
                {item.packCount}
              </Text>
              <View style={styles.lineChips}>
                <StatusChip label={`${t('grade')} ${item.grade}`} tone="info" />
                {item.channelName ? <StatusChip label={item.channelName} tone="neutral" /> : null}
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setLines((current) => current.filter((_, i) => i !== index))}
              style={styles.removeButton}
              testID={`wo-line-remove-${index}`}
            >
              <Text style={styles.removeText}>{t('remove')}</Text>
            </Pressable>
          </View>
        )}
        ListFooterComponent={
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setItemQuery('');
              setStep('pickItem');
            }}
            style={({ pressed }) => [styles.addItemButton, pressed && styles.pickRowPressed]}
            testID="wo-add-item"
          >
            <Text style={styles.addItemText}>+ {t('addItem')}</Text>
          </Pressable>
        }
      />
      <View style={styles.footer}>
        <Text style={styles.noteText}>{t('storeAllotmentNote')}</Text>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <BigActionButton
          label={t('saveWorkOrder')}
          onPress={() => void onSave()}
          disabled={lines.length === 0}
          loading={submitting}
          testID="wo-save"
        />
      </View>
    </View>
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
  workerBadge: {
    flexShrink: 1,
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  section: {
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  stepTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  form: {
    padding: spacing.md,
    gap: spacing.md,
  },
  fieldLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  pickRow: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.25,
    justifyContent: 'center',
    gap: spacing.xs,
  },
  pickRowPressed: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  pickName: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  pickMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  emptyText: {
    fontSize: typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
  lineRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
  lineChips: {
    flexDirection: 'row',
    gap: spacing.xs,
    flexWrap: 'wrap',
  },
  removeButton: {
    minHeight: touch.minTarget,
    minWidth: touch.minTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  removeText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '700',
  },
  addItemButton: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  addItemText: {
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
  noteText: {
    fontSize: typography.caption,
    color: colors.textSecondary,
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

export default NewWorkOrderView;
