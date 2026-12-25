import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { StockCurrentResponse, StockCurrentRow } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { appOutbox } from '../../core/outbox/appOutbox';
import { useAuth } from '../../core/auth/AuthContext';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { parseNonNegative, round2 } from '../../core/util/number';
import DropdownFilter from '../../core/ui/DropdownFilter';
import { availableUnits, factorFor } from '../purchases/buyUnits';
import {
  buildStockCountPayload,
  computeVariance,
  StockCountValidationError,
  submitStockCount,
  type CountGrade,
} from './stockCountSubmit';

type Step = 'pickItem' | 'count' | 'result';

type Result = { kind: 'created'; variance: string } | { kind: 'queued' };

/**
 * Grades that can be hand-counted. U is deliberately absent: ungraded stock is
 * what the gate posts on arrival and what grading draws down, so it is a
 * staging balance rather than something anyone counts on a shelf. It stays in
 * DISPLAY_BUCKETS so the parts still add up to the total.
 */
const GRADES: CountGrade[] = ['A', 'B'];

/**
 * Where stock can be moved TO. 'reject' is the backend's name for waste; it is
 * shown as "Waste" because nobody at a warehouse calls it a rejection.
 * Mirrors regradeTo in backend/internal/modules/grd/regrade.go.
 */
type RegradeTarget = 'A' | 'B' | 'reject';
/**
 * U is not a target. Ungraded is a thing produce ARRIVES as, not a state it can
 * be put back into: grading is what empties U, and letting the stock screen
 * push stock back in would manufacture ungraded stock that never came through a
 * gate. Moving stock OUT of U is the grading screen's job.
 */
const REGRADE_TARGETS: RegradeTarget[] = ['A', 'B', 'reject'];
/**
 * Buckets shown in the on-hand breakdown. 'P' (already packed) and 'U' (still
 * ungraded) are listed so the parts add up to the total, but neither is in
 * GRADES: packed stock is reserved and ungraded stock is a staging balance, so
 * neither may become a countable option. Dropping them from the breakdown as
 * well would hide real stock the warehouse is holding.
 */
const DISPLAY_BUCKETS = ['A', 'B', 'U', 'P'] as const;

/**
 * Field stock count (TC-STK-11): pick an on-hand item, pick a grade, read the
 * current system qty, count the shelf, give a reason, and submit offline-first.
 * A live variance preview (counted − system) signals shrinkage vs surplus.
 */
export function StockCountScreen() {
  const { t, lang } = useLanguage();
  const api = useApiClient();

  const query = useQuery({
    queryKey: ['stock-current'],
    queryFn: () => api.request<StockCurrentResponse>('/api/v1/stock/current'),
  });

  const [step, setStep] = useState<Step>('pickItem');
  const [item, setItem] = useState<StockCurrentRow | null>(null);
  const [grade, setGrade] = useState<CountGrade>('A');
  const [countText, setCountText] = useState('');
  /**
   * The unit the count is being entered in. Stock is stacked the way it
   * arrived — avocado in trays, not in the pieces the ledger keeps — and making
   * someone divide by twenty at 5am is where a wrong count comes from. The
   * ledger is still written in the base unit; only the typing changes.
   */
  const [countUom, setCountUom] = useState('');
  /** Category filter above the item list. null = every category. */
  const [category, setCategory] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  // Moving stock between grades is a GRD:Write action, held by Admin and
  // Supervisor only — a Gatekeeper has STK:Write and reaches this screen, but
  // would get a 403. Offering a button whose only outcome is a refusal is
  // worse than not offering it.
  const { user } = useAuth();
  const canRegrade = (user?.permissions.GRD ?? 'none') !== 'none';
  const [regradeTo, setRegradeTo] = useState<RegradeTarget | ''>('');
  const [regradeQty, setRegradeQty] = useState('');
  const [regradeReason, setRegradeReason] = useState('');

  const itemName = (row: { nameEn: string; nameHi?: string }) =>
    lang === 'hi' && row.nameHi ? row.nameHi : row.nameEn;

  /** System qty for the chosen item+grade as a display string ('0' when none). */
  const systemQtyText = item?.byGrade[grade] ?? '0';
  const systemQty = round2(Number(systemQtyText) || 0);

  const openItem = (row: StockCurrentRow) => {
    setItem(row);
    // Default to the first grade the item actually has stock in.
    const firstGrade = GRADES.find((g) => row.byGrade[g] !== undefined) ?? 'A';
    setGrade(firstGrade);
    setCountText('');
    // Default to the unit the balance is kept in, so doing nothing is correct.
    setCountUom(row.baseUom ?? '');
    setReason('');
    setRegradeTo('');
    setRegradeQty('');
    setRegradeReason('');
    setError(null);
    setStep('count');
  };

  /**
   * Move part of this item's stock from the grade being viewed into another —
   * or to waste.
   *
   * Deliberately NOT offline-queued, unlike the count. A regrade is only valid
   * against a balance that still exists: replaying "move 8 kg of A to B" hours
   * later, after that A has been packed and shipped, would post a debit the
   * pool can no longer cover. The count is a statement about a shelf and keeps;
   * this is a transfer and has to be agreed now.
   */
  const submitRegrade = async () => {
    if (!item || regradeTo === '') return;
    const qty = Number(regradeQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setError(t('enterValidAmount'));
      return;
    }
    if (qty > systemQty) {
      // The server refuses this too; saying so here saves a round trip and
      // names the number the grader can actually move.
      setError(`${t('onlyAvailable')} ${systemQty} ${item.baseUom ?? ''}`.trim());
      return;
    }
    if (regradeReason.trim() === '') {
      setError(t('reasonRequired'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.request('/api/v1/stock/regrade', {
        method: 'POST',
        body: {
          itemId: item.itemId,
          fromGrade: grade,
          toGrade: regradeTo,
          qty: regradeQty.trim(),
          reason: regradeReason.trim(),
        },
      });
      setRegradeTo('');
      setRegradeQty('');
      setRegradeReason('');
      await query.refetch();
      setStep('pickItem');
      setItem(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  const goBack = () => {
    setError(null);
    setStep('pickItem');
    setItem(null);
  };

  const onDone = () => {
    setResult(null);
    setItem(null);
    setStep('pickItem');
    void query.refetch();
  };

  const stockRows = query.data?.stock ?? [];
  /**
   * The categories actually holding stock, not every category the catalogue
   * defines — a filter that can only produce an empty screen is not a filter.
   */
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const row of stockRows) {
      if (row.category) seen.add(row.category);
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [stockRows]);
  const visibleStock = useMemo(
    () => (category === null ? stockRows : stockRows.filter((r) => r.category === category)),
    [stockRows, category],
  );

  const counted = parseNonNegative(countText);
  /**
   * What one of the chosen unit is worth in the item's base unit.
   *
   * `?? 1` matches factorFor's own answer for the base unit and for an item
   * with no map: leave the number alone. It is never a guess at a conversion
   * that was not recorded — units with no factor are not offered at all.
   */
  const countFactor = item && countUom ? (factorFor(item, countUom) ?? 1) : 1;
  /** The count in the ledger's unit, which is what actually gets posted. */
  const countedBase = counted !== null ? round2(counted * countFactor) : null;
  const unitChoices = useMemo(() => (item ? availableUnits(item) : []), [item]);
  const hasCount = countText.trim() !== '' && counted !== null;
  const canSubmit = !!item && hasCount && reason.trim() !== '';

  const onSubmit = async () => {
    if (!item) return;
    setError(null);
    let payload;
    try {
      payload = buildStockCountPayload({
        itemId: item.itemId,
        grade,
        // Posted in the base unit whatever was typed: the ledger has one unit
        // per item, and a tray count written as pieces is the same class of
        // bug as a kg figure labelled pieces.
        countedQty: countedBase ?? Number.NaN,
        reason,
      });
    } catch (e) {
      if (e instanceof StockCountValidationError) {
        setError(t(e.code));
        return;
      }
      throw e;
    }
    setSubmitting(true);
    const res = await submitStockCount(api, appOutbox, payload);
    setSubmitting(false);
    switch (res.status) {
      case 'created':
        setResult({ kind: 'created', variance: res.response.variance });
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
        {result.kind === 'created' ? (
          <>
            <StatusChip label={t('countPosted')} tone="success" />
            <VarianceBadge
              variance={Number(result.variance)}
              text={result.variance}
              unit={item?.baseUom ?? t('kg')}
              t={t}
              big
            />
          </>
        ) : (
          <StatusChip label={t('willSync')} tone="warning" />
        )}
        <View style={styles.fullWidth}>
          <BigActionButton label={t('done')} onPress={onDone} testID="count-done" />
        </View>
      </View>
    );
  }

  const header = (
    <View style={styles.stepHeader}>
      <Pressable accessibilityRole="button" onPress={goBack} style={styles.backButton} testID="count-back">
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      {item ? <Text style={styles.itemBadge}>{itemName(item)}</Text> : null}
    </View>
  );

  // ---- count form ----
  if (step === 'count' && item) {
    const variance = computeVariance(systemQty, countedBase ?? 0);
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{itemName(item)}</Text>
          <View>
            <Text style={styles.fieldLabel}>{t('gradeLabel')}</Text>
            <Segmented<CountGrade>
              options={GRADES.map((g) => ({ value: g, label: g }))}
              value={grade}
              onChange={setGrade}
              testID="count-grade"
            />
          </View>
          <View style={styles.systemRow}>
            <Text style={styles.systemLabel}>{t('systemQty')}</Text>
            <Text style={styles.systemValue} testID="count-system-qty">
              {systemQtyText} {item?.baseUom ?? t('kg')}
            </Text>
          </View>
          {unitChoices.length > 1 ? (
            /* Only worth showing when the item genuinely has another unit;
               a lone "kg" dropdown is a control that can only do nothing. */
            <View>
              <Text style={styles.fieldLabel}>{t('countedIn')}</Text>
              <DropdownFilter
                label={t('unit')}
                value={countUom || (item?.baseUom ?? '')}
                options={unitChoices}
                onChange={(next) => setCountUom(next ?? item?.baseUom ?? '')}
                testID="count-uom"
              />
            </View>
          ) : null}
          <FieldInput
            label={`${t('countedQty')} (${countUom || item?.baseUom || t('kg')})`}
            value={countText}
            onChangeText={setCountText}
            keyboardType="decimal-pad"
            autoFocus
            testID="count-qty"
          />
          {countFactor !== 1 && counted !== null ? (
            /* Show the multiplication rather than asking anyone to trust it —
               a wrong factor is otherwise invisible until the next count
               disagrees. Mirrors the buying screen's preview. */
            <Text style={styles.convertedNote} testID="count-converted">
              = {countedBase} {item?.baseUom ?? t('kg')}
            </Text>
          ) : null}
          {hasCount ? (
            <View style={[styles.varianceRow, varianceTone(variance).row]}>
              <Text style={styles.varianceCaption}>{t('varianceLabel')}</Text>
              <VarianceBadge
                variance={variance}
                text={formatSigned(variance)}
                unit={item?.baseUom ?? t('kg')}
                t={t}
              />
            </View>
          ) : null}
          <FieldInput
            label={t('reasonLabel')}
            value={reason}
            onChangeText={setReason}
            testID="count-reason"
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton
            label={t('saveCount')}
            onPress={() => void onSubmit()}
            disabled={!canSubmit}
            loading={submitting}
            testID="count-submit"
          />

          {/* Re-grade. Below the count so the primary job of this screen stays
              first; visible only to a role that may actually perform it. */}
          {canRegrade ? (
            <View style={styles.regradeBox} testID="regrade-box">
              <Text style={styles.regradeTitle}>
                {t('moveFromGrade')} {grade}
              </Text>
              <Text style={styles.regradeHint}>{t('moveFromGradeHint')}</Text>
              <View style={styles.gradeRow}>
                {REGRADE_TARGETS.filter((g) => g !== grade).map((g) => {
                  const on = regradeTo === g;
                  return (
                    <Pressable
                      key={g}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={g === 'reject' ? t('waste') : `${t('grade')} ${g}`}
                      onPress={() => setRegradeTo(on ? '' : g)}
                      style={[styles.gradeChip, on && styles.gradeChipOn]}
                      testID={`regrade-to-${g}`}
                    >
                      <Text style={[styles.gradeChipText, on && styles.gradeChipTextOn]}>
                        {g === 'reject' ? t('waste') : g}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {regradeTo !== '' ? (
                <>
                  <FieldInput
                    label={`${t('qtyLabel')} (${item.baseUom ?? ''})`.trim()}
                    value={regradeQty}
                    onChangeText={setRegradeQty}
                    keyboardType="decimal-pad"
                    testID="regrade-qty"
                  />
                  <Text style={styles.regradeHint}>
                    {t('available')} {systemQty} {item.baseUom ?? ''}
                  </Text>
                  <FieldInput
                    label={t('reason')}
                    value={regradeReason}
                    onChangeText={setRegradeReason}
                    testID="regrade-reason"
                  />
                  <BigActionButton
                    label={t('moveStock')}
                    onPress={() => void submitRegrade()}
                    loading={submitting}
                    testID="regrade-submit"
                  />
                </>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  // ---- item picker ----
  return (
    <View style={styles.container}>
      <Text style={styles.listTitle}>{t('pickItemLabel')}</Text>
      {categories.length > 1 ? (
        /* Only when there is a real choice to make: a single-category filter
           can only ever return the list you are already looking at. */
        <View style={styles.catRow}>
          <DropdownFilter
            label={t('category')}
            allLabel={t('allCategories')}
            value={category}
            options={categories}
            onChange={setCategory}
            testID="count-category"
          />
        </View>
      ) : null}
      <FlatList
        data={visibleStock}
        keyExtractor={(row) => row.itemId}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          <Text style={styles.emptyText}>{query.isPending ? t('loading') : t('noStockToday')}</Text>
        }
        renderItem={({ item: row }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openItem(row)}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            testID={`count-item-${row.itemId}`}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowName}>{itemName(row)}</Text>
              <Text style={styles.rowMeta}>
                {DISPLAY_BUCKETS.filter((g) => row.byGrade[g] !== undefined)
                  .map((g) => `${g === 'P' ? t('packedShort') : g} ${row.byGrade[g]}`)
                  .join(' · ')}
              </Text>
            </View>
            <Text style={styles.rowTotal}>
              {row.total} {row.baseUom ?? t('kg')}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/** Zero → neutral, negative → shrinkage (danger), positive → surplus (info). */
function varianceTone(variance: number): { chip: 'neutral' | 'danger' | 'info'; row: object } {
  if (variance < 0) return { chip: 'danger', row: styles.varianceRowNeg };
  if (variance > 0) return { chip: 'info', row: styles.varianceRowPos };
  return { chip: 'neutral', row: styles.varianceRowZero };
}

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function VarianceBadge({
  variance,
  text,
  unit,
  t,
  big,
}: {
  variance: number;
  text: string;
  /** The counted item's own unit; kg only when the item is actually weighed. */
  unit: string;
  t: (key: 'shrinkage' | 'surplus') => string;
  big?: boolean;
}) {
  const tone = varianceTone(variance).chip;
  const suffix = variance < 0 ? ` ${t('shrinkage')}` : variance > 0 ? ` ${t('surplus')}` : '';
  const label = `${text} ${unit}${suffix}`;
  if (big) {
    return (
      <Text
        style={[
          styles.varianceBig,
          tone === 'danger' && styles.varianceBigNeg,
          tone === 'info' && styles.varianceBigPos,
        ]}
        testID="count-variance"
      >
        {label}
      </Text>
    );
  }
  return <StatusChip label={label} tone={tone} testID="count-variance" />;
}

const styles = StyleSheet.create({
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
  fieldLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
    marginBottom: spacing.xs,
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
  gradeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  gradeChip: {
    minHeight: touch.minTarget,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  gradeChipOn: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  gradeChipText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  gradeChipTextOn: { color: colors.surface },
  regradeBox: {
    marginTop: spacing.lg,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    gap: spacing.sm,
  },
  regradeTitle: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  regradeHint: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  varianceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget,
  },
  varianceRowNeg: {
    backgroundColor: '#F7DFDD',
  },
  varianceRowPos: {
    backgroundColor: '#DFEAF5',
  },
  varianceRowZero: {
    backgroundColor: '#E8EBEA',
  },
  varianceCaption: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  varianceBig: {
    fontSize: typography.display,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  varianceBigNeg: {
    color: colors.danger,
  },
  varianceBigPos: {
    color: colors.info,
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
  catRow: { paddingHorizontal: 16, paddingBottom: 8 },
  /** The "= 80 piece" line under the count box; quiet, but always present. */
  convertedNote: { fontSize: 14, color: '#4A5250', marginTop: -4 },
  fullWidth: {
    width: '100%',
  },
});

export default StockCountScreen;
