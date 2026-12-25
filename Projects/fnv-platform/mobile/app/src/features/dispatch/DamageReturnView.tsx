import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MediaResponse, TripLine } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { uploadFile } from '../../core/api/uploadFile';
import { uuid } from '../../core/api/uuid';
import { appOutbox } from '../../core/outbox/appOutbox';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { parsePositive } from '../../core/util/number';
import { submitRtvNote } from './rtvSubmit';
import type { StoreGroup } from './tripLines';

type Phase = 'entry' | 'saved' | 'queued';

/**
 * Camera first for damage evidence at the store, library fallback for
 * emulators. Null = user cancelled. Mirrors grading's video capture.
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
 * Later return ("Report damage"), available per store once its receiving is
 * recorded: pick the line, enter qty + reason, POST the RTV note. The 409
 * over-return (names dispatched and already-returned amounts) surfaces
 * verbatim.
 */
export function DamageReturnView({
  dispatchId,
  group,
  onClose,
}: {
  dispatchId: string;
  group: StoreGroup;
  onClose: () => void;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { accessToken } = useAuth();

  const [phase, setPhase] = useState<Phase>('entry');
  const [lineId, setLineId] = useState<string | null>(null);
  const [qtyText, setQtyText] = useState('');
  const [reason, setReason] = useState('');
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onRecordVideo = async () => {
    setError(null);
    let asset: ImagePicker.ImagePickerAsset | null;
    try {
      asset = await pickVideo();
    } catch {
      setError(t('videoPickFailed'));
      return;
    }
    if (!asset || !asset.uri) return; // Cancelled.
    setUploading(true);
    try {
      const media = await uploadFile<MediaResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: '/api/v1/media',
        file: {
          uri: asset.uri,
          name: asset.fileName ?? 'damage-video.mp4',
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

  const lineTitle = (line: TripLine) =>
    bilingualName(line, lang);

  const onSave = async () => {
    setError(null);
    const line = group.lines.find((l) => l.id === lineId);
    if (!line) return;
    const qty = parsePositive(qtyText);
    if (qty === null) {
      setError(t('enterValidAmount'));
      return;
    }
    setSubmitting(true);
    // Trip lines may lack storeId until the backend adds it (see
    // TripLine.storeId); the storeCode is the pragmatic fallback.
    const result = await submitRtvNote(api, appOutbox, dispatchId, {
      storeId: group.storeId ?? group.storeCode,
      lines: [
        {
          dispatchLineId: line.id,
          qty,
          reasonCode: reason.trim(),
          videoMediaId: mediaId ?? undefined,
        },
      ],
    });
    setSubmitting(false);
    switch (result.status) {
      case 'created':
        setPhase('saved');
        break;
      case 'queued':
        // Offline — the return is safe in the outbox and syncs on reconnect.
        setPhase('queued');
        break;
      case 'rejected':
        // The 409 over-return (and the 400 missing-reason) surface verbatim.
        setError(result.message);
        break;
    }
  };

  const header = (
    <View style={styles.stepHeader}>
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.backButton} testID="damage-back">
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      <Text style={styles.storeBadge}>{group.storeCode}</Text>
    </View>
  );

  if (phase === 'queued') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.centered}>
          <StatusChip label={t('willSync')} tone="warning" testID="damage-queued" />
          <View style={styles.fullWidth}>
            <BigActionButton label={t('done')} onPress={onClose} testID="damage-done-queued" />
          </View>
        </View>
      </View>
    );
  }

  if (phase === 'saved') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.centered}>
          <StatusChip label={t('damageSaved')} tone="success" testID="damage-saved" />
          <View style={styles.fullWidth}>
            <BigActionButton label={t('done')} onPress={onClose} testID="damage-done" />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {header}
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={styles.stepTitle}>{t('reportDamage')}</Text>
        <Text style={styles.fieldLabel}>{t('selectLine')}</Text>
        {group.lines.map((line) => {
          const selected = line.id === lineId;
          return (
            <Pressable
              key={line.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => {
                setLineId(line.id)
                setMediaId(null) // video is per-line
              }}
              style={[styles.pickRow, selected && styles.pickRowSelected]}
              testID={`damage-line-${line.id}`}
            >
              <View style={styles.pickMain}>
                <Text style={styles.pickName}>{lineTitle(line)}</Text>
                <Text style={styles.pickMeta}>
                  {t('grade')} {line.grade} · {t('dispatched')} {line.qty}{' '}
                  {line.baseUom ?? t('kg')}
                </Text>
              </View>
              {selected ? <Text style={styles.pickCheck}>✓</Text> : null}
            </Pressable>
          );
        })}
        <FieldInput
          label={`${t('qtyKg')} (${group.lines.find((l) => l.id === lineId)?.baseUom ?? t('kg')})`}
          value={qtyText}
          onChangeText={setQtyText}
          keyboardType="decimal-pad"
          testID="damage-qty"
        />
        <FieldInput
          label={t('reasonCode')}
          value={reason}
          onChangeText={setReason}
          testID="damage-reason"
        />
        <View style={styles.videoSection}>
          {mediaId ? <StatusChip label={t('videoAttached')} tone="success" /> : null}
          <Pressable
            accessibilityRole="button"
            onPress={uploading ? undefined : () => void onRecordVideo()}
            style={({ pressed }) => [styles.videoButton, pressed && styles.videoButtonPressed]}
            testID="damage-record-video"
          >
            <Text style={styles.videoButtonText}>
              {uploading ? t('uploadingVideo') : `● ${t('recordVideoProof')}`}
            </Text>
          </Pressable>
        </View>
        {error ? (
          <Text style={styles.errorText} testID="damage-error">
            {error}
          </Text>
        ) : null}
        <BigActionButton
          label={t('reportDamage')}
          onPress={() => void onSave()}
          disabled={!lineId}
          loading={submitting}
          testID="damage-save"
        />
      </ScrollView>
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
  storeBadge: {
    flexShrink: 1,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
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
  },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.25,
  },
  pickRowSelected: {
    backgroundColor: colors.brandLight,
    borderColor: colors.brand,
  },
  pickMain: {
    flex: 1,
    gap: spacing.xs,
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
  pickCheck: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.brand,
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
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
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.lg,
  },
  fullWidth: {
    width: '100%',
  },
});

export default DamageReturnView;
