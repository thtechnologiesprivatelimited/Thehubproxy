import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { MediaResponse, StockIn, StockInsResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { uploadFile } from '../../core/api/uploadFile';
import { uuid } from '../../core/api/uuid';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import DropdownFilter from '../../core/ui/DropdownFilter';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { FieldInput } from '../../core/ui/FieldInput';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { parseNonNegative, qtyOf, round3 } from '../../core/util/number';
import { buildGradingPayload, GradingValidationError, isBalanced, submitGrading } from './gradingSubmit';

/**
 * Camera first (mandi evidence), library fallback for dev/emulators where a
 * camera is unavailable or permission is denied. Null = user cancelled.
 */
async function pickVideo(): Promise<ImagePicker.ImagePickerAsset | null> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (permission.granted) {
      const shot = await ImagePicker.launchCameraAsync({
        mediaTypes: ['videos'],
        videoMaxDuration: 120,
      });
      return shot.canceled ? null : (shot.assets[0] ?? null);
    }
  } catch {
    // Camera unavailable — fall through to the library picker.
  }
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos'] });
  return picked.canceled ? null : (picked.assets[0] ?? null);
}

/**
 * Grading: today's confirmed, ungraded stock-ins. Three big grade inputs with
 * a live sum-vs-expected indicator; reject > 0 requires a video proof that is
 * uploaded to /media first. Server errors are shown verbatim (actionable).
 */
export function GradingScreen() {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { accessToken } = useAuth();
  const { date } = useFulfilmentDate();

  const query = useQuery({
    queryKey: ['stock-ins', date],
    queryFn: () => api.request<StockInsResponse>(`/api/v1/stock-ins?date=${date}`),
  });

  // The day's queue runs to 130 receipts. Ordering stays OLDEST FIRST — this is
  // fresh produce and the crate that arrived first should be graded first — so
  // finding one particular lot means a search, the same one the buy list and
  // the work-order picker already have. Without it a receipt that landed at
  // 11am sits below a hundred others and reads as missing.
  const [search, setSearch] = useState('');
  /** Category filter above the queue. null = every category. */
  const [category, setCategory] = useState<string | null>(null);
  const [selected, setSelected] = useState<StockIn | null>(null);
  const [gradeAText, setGradeAText] = useState('');
  const [gradeBText, setGradeBText] = useState('');
  const [rejectText, setRejectText] = useState('');
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ungraded = (query.data?.stockIns ?? []).filter(
    (stockIn) => !stockIn.graded && stockIn.status === 'confirmed',
  );
  // Matches either name or the vendor, because a grader looking for one lot
  // knows it as "the avocados" or as "Arun's crates", and often only one.
  const needle = search.trim().toLowerCase();
  /**
   * The categories actually waiting to be graded, not every category the
   * catalogue defines — a chip that can only produce an empty queue is noise.
   */
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const r of ungraded) {
      if (r.category) seen.add(r.category);
    }
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [ungraded]);
  const rows = ungraded.filter((r) => {
    if (category !== null && r.category !== category) return false;
    if (needle === '') return true;
    return [r.nameEn, r.nameHi, r.vendorName]
      .some((f) => (f ?? '').toLowerCase().includes(needle));
  });

  const itemName = (row: { nameEn: string; nameHi?: string }) =>
    lang === 'hi' && row.nameHi ? row.nameHi : row.nameEn;

  const openRow = (row: StockIn) => {
    setSelected(row);
    setGradeAText('');
    setGradeBText('');
    setRejectText('');
    setMediaId(null);
    setError(null);
  };

  const closeForm = () => {
    setSelected(null);
    // Everything downstream of a grading is now wrong: stock moves out of
    // ungraded into A/B, which changes on-hand, the home day summary and what
    // packing can be given. Refetching only this screen's own list left all
    // three showing pre-grading figures until something else happened to
    // refresh them.
    void queryClient.invalidateQueries();
  };

  const onRecordVideo = async () => {
    setError(null);
    let asset: ImagePicker.ImagePickerAsset | null;
    try {
      asset = await pickVideo();
    } catch {
      setError(t('videoPickFailed'));
      return;
    }
    if (!asset) return; // Cancelled.
    setUploading(true);
    try {
      if (!asset.uri) {
        setError(`Video has no file path (asset keys: ${Object.keys(asset).join(', ')})`);
        return;
      }
      // Uploaded over XMLHttpRequest rather than the shared api.request().
      // Expo's fetch builds multipart bodies in JS and throws
      // "Unsupported FormDataPart implementation" on a {uri,name,type} part;
      // XHR is React Native's own path and streams the video off disk instead
      // of loading it into memory. See core/api/uploadFile.
      const media = await uploadFile<MediaResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: '/api/v1/media',
        file: {
          uri: asset.uri,
          name: asset.fileName ?? 'wastage-video.mp4',
          type: asset.mimeType ?? 'video/mp4',
        },
        fields: { kind: 'wastage_video' },
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          'Idempotency-Key': uuid(),
        },
      });
      setMediaId(media.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setUploading(false);
    }
  };

  const onSave = async () => {
    if (!selected) return;
    setError(null);
    let payload;
    try {
      payload = buildGradingPayload({
        stockInId: selected.id,
        gradeA: parseNonNegative(gradeAText),
        gradeB: parseNonNegative(gradeBText),
        reject: parseNonNegative(rejectText),
        expected: qtyOf(selected.qty),
        videoMediaId: mediaId,
      });
    } catch (e) {
      if (e instanceof GradingValidationError) {
        setError(t(e.code));
        return;
      }
      throw e;
    }
    setSubmitting(true);
    const res = await submitGrading(api, payload);
    setSubmitting(false);
    if (res.status === 'created') {
      closeForm();
    } else {
      // Actionable server messages (e.g. same-day-only) surfaced verbatim.
      setError(res.message);
    }
  };

  if (selected) {
    const gradeA = parseNonNegative(gradeAText) ?? 0;
    const gradeB = parseNonNegative(gradeBText) ?? 0;
    const reject = parseNonNegative(rejectText) ?? 0;
    // Through qtyOf and at 3 decimals, matching the server exactly. The old
    // pair — a raw string treated as a number, and a ±0.01 tolerance against an
    // exact server check — is why this screen showed a green "balanced" badge
    // and then refused to save.
    const sum = round3(gradeA + gradeB + reject);
    const expected = qtyOf(selected.qty);
    const balanced = isBalanced(sum, expected);

    return (
      <View style={styles.container}>
        <View style={styles.stepHeader}>
          <Pressable
            accessibilityRole="button"
            onPress={closeForm}
            style={styles.backButton}
            testID="grading-back"
          >
            <Text style={styles.backText}>‹ {t('back')}</Text>
          </Pressable>
          <Text style={styles.vendorBadge}>{selected.vendorName}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>
            {itemName(selected)} · {expected} {selected.baseUom ?? t('kg')}
          </Text>
          <FieldInput
            label={t('firstQuality')}
            value={gradeAText}
            onChangeText={setGradeAText}
            keyboardType="decimal-pad"
            autoFocus
            testID="grade-a"
          />
          <FieldInput
            label={t('secondQuality')}
            value={gradeBText}
            onChangeText={setGradeBText}
            keyboardType="decimal-pad"
            testID="grade-b"
          />
          <FieldInput
            label={t('reject')}
            value={rejectText}
            onChangeText={setRejectText}
            keyboardType="decimal-pad"
            testID="grade-reject"
          />
          <View style={[styles.sumRow, balanced ? styles.sumBalanced : styles.sumOff]}>
            <Text style={[styles.sumText, balanced ? styles.sumTextBalanced : styles.sumTextOff]}>
              {t('sumLabel')}: {sum} {selected.baseUom ?? t('kg')} / {t('expectedLabel')}:{' '}
              {expected} {selected.baseUom ?? t('kg')}
            </Text>
          </View>
          {reject > 0 ? (
            <View style={styles.videoSection}>
              {mediaId ? <StatusChip label={t('videoAttached')} tone="success" /> : null}
              <Pressable
                accessibilityRole="button"
                onPress={uploading ? undefined : () => void onRecordVideo()}
                style={({ pressed }) => [styles.videoButton, pressed && styles.videoButtonPressed]}
                testID="record-video"
              >
                <Text style={styles.videoButtonText}>
                  {uploading ? t('uploadingVideo') : `● ${t('recordVideoProof')}`}
                </Text>
              </Pressable>
            </View>
          ) : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton
            label={t('saveGrading')}
            onPress={() => void onSave()}
            loading={submitting}
            disabled={uploading}
            testID="grading-save"
          />
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      <Text style={styles.listTitle}>
        {t('toGrade')}
        {needle === '' && category === null ? '' : `  ·  ${rows.length}/${ungraded.length}`}
      </Text>
      <View style={styles.searchRow}>
        <FieldInput
          label={t('searchItem')}
          value={search}
          onChangeText={setSearch}
          testID="grading-search"
        />
      </View>
      {categories.length > 1 ? (
        /* Only when there is a real choice: with one category the filter can
           only return the queue already on screen. */
        <View style={styles.catRow}>
          <DropdownFilter
            label={t('category')}
            allLabel={t('allCategories')}
            value={category}
            options={categories}
            onChange={setCategory}
            testID="grading-category"
          />
        </View>
      ) : null}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <ListPlaceholder
            query={query}
            empty={needle === '' ? t('nothingToGrade') : t('noMatchForSearch')}
          />
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openRow(item)}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            testID={`grade-${item.id}`}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowName}>{itemName(item)}</Text>
              <Text style={styles.rowMeta}>
                {item.qty} {item.baseUom ?? t('kg')} · {item.vendorName}
              </Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  catRow: { paddingHorizontal: 16, paddingBottom: 8 },
  searchRow: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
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
  vendorBadge: {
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
  sumRow: {
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  sumBalanced: {
    backgroundColor: colors.brandLight,
  },
  sumOff: {
    backgroundColor: '#F6EBD4',
  },
  sumText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  sumTextBalanced: {
    color: colors.success,
  },
  sumTextOff: {
    color: colors.warning,
  },
  videoSection: {
    gap: spacing.sm,
  },
  videoButton: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.danger,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  videoButtonPressed: {
    backgroundColor: '#F7DFDD',
  },
  videoButtonText: {
    color: colors.danger,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
  },
});

export default GradingScreen;
