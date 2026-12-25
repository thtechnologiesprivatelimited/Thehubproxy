import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import type { GateReasonCode, MediaResponse, TripLine } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useAuth } from '../../core/auth/AuthContext';
import { uploadFile } from '../../core/api/uploadFile';
import { uuid } from '../../core/api/uuid';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { appOutbox } from '../../core/outbox/appOutbox';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { parseNonNegative } from '../../core/util/number';
import {
  receivingLineBalanced,
  receivingLineSum,
  submitReceiving,
  validateReceivingLines,
  type ReceivingLineDraft,
  type ReceivingPayload,
} from './receivingSubmit';
import type { StoreGroup } from './tripLines';

type Phase = 'entry' | 'saved' | 'queued';

interface LineDraftText {
  accepted: string;
  rejected: string;
  notSent: string;
  reason: GateReasonCode | '';
}

const EMPTY_DRAFT: LineDraftText = { accepted: '', rejected: '', notSent: '', reason: '' };

/**
 * Request #9: a photo at the door. Camera first, library fallback for
 * emulators; null means the driver cancelled. Mirrors the damage-video picker,
 * but stills — the driver is standing at a door with the van running, and a
 * photo is what proves "delivered here, in this state".
 */
async function pickProofPhoto(): Promise<ImagePicker.ImagePickerAsset | null> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (permission.granted) {
      const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] });
      return shot.canceled ? null : (shot.assets[0] ?? null);
    }
  } catch {
    // Camera unavailable — fall through to the library picker.
  }
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] });
  return picked.canceled ? null : (picked.assets[0] ?? null);
}

/**
 * Receiving entry for one store: per line accepted / rejected-at-gate /
 * not-sent with a live sum-vs-dispatched indicator, a gate-reason picker
 * whenever rejected > 0, the acknowledgment ref, and the offline-first
 * submit (network failure → outbox 'receiving' op → "saved on phone").
 */
export function ReceivingView({
  dispatchId,
  group,
  onClose,
}: {
  dispatchId: string;
  group: StoreGroup;
  /** `recorded` is true when the receiving was created or queued. */
  onClose: (recorded: boolean) => void;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();

  const [phase, setPhase] = useState<Phase>('entry');
  const [drafts, setDrafts] = useState<Record<string, LineDraftText>>(() =>
    Object.fromEntries(group.lines.map((line) => [line.id, { ...EMPTY_DRAFT }])),
  );
  const [ackRef, setAckRef] = useState('');
  const [proofMediaId, setProofMediaId] = useState<string | null>(null);
  const [driverNote, setDriverNote] = useState('');
  const [uploadingProof, setUploadingProof] = useState(false);
  const { accessToken } = useAuth();

  // Uploaded through the trip-scoped route, which a driver may call for their
  // own trip. The general evidence route also carries driver KYC, so drivers
  // deliberately have no access to it.
  const onCapturePhoto = async () => {
    setError(null);
    let asset: ImagePicker.ImagePickerAsset | null;
    try {
      asset = await pickProofPhoto();
    } catch {
      setError(t('photoPickFailed'));
      return;
    }
    if (!asset?.uri) return; // Cancelled.
    setUploadingProof(true);
    try {
      const media = await uploadFile<MediaResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: `/api/v1/dispatches/${dispatchId}/proof`,
        file: {
          uri: asset.uri,
          name: asset.fileName ?? 'delivery-proof.jpg',
          type: asset.mimeType ?? 'image/jpeg',
        },
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          'Idempotency-Key': uuid(),
        },
      });
      setProofMediaId(media.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setUploadingProof(false);
    }
  };
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setDraft = (lineId: string, patch: Partial<LineDraftText>) =>
    setDrafts((current) => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));

  const lineTitle = (line: TripLine) =>
    bilingualName(line, lang);

  const onSave = async () => {
    setError(null);
    const draftLines: ReceivingLineDraft[] = [];
    for (const line of group.lines) {
      const draft = drafts[line.id];
      const accepted = parseNonNegative(draft.accepted);
      const rejected = parseNonNegative(draft.rejected);
      const notSent = parseNonNegative(draft.notSent);
      if (accepted === null || rejected === null || notSent === null) {
        setError(t('enterValidAmount'));
        return;
      }
      draftLines.push({
        dispatchLineId: line.id,
        acceptedQty: accepted,
        gateRejectedQty: rejected,
        notSentQty: notSent,
        ...(draft.reason && rejected > 0 ? { gateReasonCode: draft.reason } : {}),
        ...(draft.reason && notSent > 0 ? { notSentReasonCode: draft.reason } : {}),
        dispatchedQty: line.qty,
      });
    }
    const invalid = validateReceivingLines(draftLines);
    if (invalid) {
      setError(t(invalid.code));
      return;
    }
    const payload: ReceivingPayload = {
      // Trip lines may lack storeId until the backend adds it (see
      // TripLine.storeId); the storeCode is the pragmatic fallback.
      storeId: group.storeId ?? group.storeCode,
      acknowledgmentRef: ackRef.trim(),
      lines: draftLines.map(({ dispatchedQty: _qty, ...line }) => line),
      ...(proofMediaId ? { proofMediaId } : {}),
      ...(driverNote.trim() ? { driverNote: driverNote.trim() } : {}),
    };
    setSubmitting(true);
    const result = await submitReceiving(api, appOutbox, dispatchId, payload);
    setSubmitting(false);
    switch (result.status) {
      case 'created':
        setPhase('saved');
        break;
      case 'queued':
        setPhase('queued');
        break;
      case 'rejected':
        // Actionable server messages (the 400 names the expected total,
        // missing gate reason) verbatim.
        setError(result.message);
        break;
    }
  };

  const header = (
    <View style={styles.stepHeader}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onClose(phase !== 'entry')}
        style={styles.backButton}
        testID="receiving-back"
      >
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
          <StatusChip label={t('willSync')} tone="warning" testID="receiving-queued" />
          <View style={styles.fullWidth}>
            <BigActionButton label={t('done')} onPress={() => onClose(true)} testID="receiving-done" />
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
          <StatusChip label={t('receivingSaved')} tone="success" testID="receiving-saved" />
          <View style={styles.fullWidth}>
            <BigActionButton label={t('done')} onPress={() => onClose(true)} testID="receiving-done" />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {header}
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={styles.stepTitle}>{t('recordReceiving')}</Text>
        {group.lines.map((line) => {
          const draft = drafts[line.id];
          const parts = {
            acceptedQty: parseNonNegative(draft.accepted) ?? 0,
            gateRejectedQty: parseNonNegative(draft.rejected) ?? 0,
            notSentQty: parseNonNegative(draft.notSent) ?? 0,
          };
          const sum = receivingLineSum(parts);
          const balanced = receivingLineBalanced(parts, line.qty);
          const needsReason = parts.gateRejectedQty > 0 || parts.notSentQty > 0;
          return (
            <View key={line.id} style={styles.lineCard} testID={`receiving-line-${line.id}`}>
              <Text style={styles.lineName}>{lineTitle(line)}</Text>
              <View style={styles.lineChips}>
                <StatusChip label={`${t('grade')} ${line.grade}`} tone="info" />
                <StatusChip
                  label={`${t('dispatched')} ${line.qty} ${line.baseUom ?? t('kg')}`}
                  tone="neutral"
                />
              </View>
              <FieldInput
                label={`${t('acceptedQty')} (${line.baseUom ?? t('kg')})`}
                value={draft.accepted}
                onChangeText={(text) => setDraft(line.id, { accepted: text })}
                keyboardType="decimal-pad"
                testID={`receiving-accepted-${line.id}`}
              />
              <FieldInput
                label={`${t('rejectedAtGate')} (${line.baseUom ?? t('kg')})`}
                value={draft.rejected}
                onChangeText={(text) => setDraft(line.id, { rejected: text })}
                keyboardType="decimal-pad"
                testID={`receiving-rejected-${line.id}`}
              />
              <FieldInput
                label={`${t('notSent')} (${line.baseUom ?? t('kg')})`}
                value={draft.notSent}
                onChangeText={(text) => setDraft(line.id, { notSent: text })}
                keyboardType="decimal-pad"
                testID={`receiving-notsent-${line.id}`}
              />
              <View
                style={[styles.sumRow, balanced ? styles.sumBalanced : styles.sumOff]}
                testID={`receiving-sum-${line.id}`}
              >
                <Text style={[styles.sumText, balanced ? styles.sumTextBalanced : styles.sumTextOff]}>
                  {t('sumLabel')}: {sum} {line.baseUom ?? t('kg')} / {t('dispatched')}:{' '}
                  {line.qty} {line.baseUom ?? t('kg')}
                </Text>
              </View>
              {needsReason ? (
                <>
                  <Text style={styles.fieldLabel}>{t('lossReason')}</Text>
                  <Segmented<GateReasonCode | ''>
                    options={[
                      { value: 'quality', label: t('reasonQuality') },
                      { value: 'late', label: t('reasonLate') },
                      { value: 'no_space', label: t('reasonNoSpace') },
                      { value: 'other', label: t('reasonOther') },
                    ]}
                    value={draft.reason}
                    onChange={(reason) => setDraft(line.id, { reason })}
                    testID={`receiving-reason-${line.id}`}
                  />
                </>
              ) : null}
            </View>
          );
        })}
        <FieldInput
          label={t('ackRef')}
          value={ackRef}
          onChangeText={setAckRef}
          testID="receiving-ackref"
        />
        {/* Request #9: proof of delivery. Both optional — most deliveries need
            neither, and making them mandatory would turn every drop into a
            camera prompt. */}
        <FieldInput
          label={t('driverNote')}
          value={driverNote}
          onChangeText={setDriverNote}
          testID="receiving-driver-note"
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => void onCapturePhoto()}
          disabled={uploadingProof}
          style={({ pressed }) => [styles.proofButton, pressed && styles.proofButtonPressed]}
          testID="receiving-capture-proof"
        >
          <Text style={styles.proofButtonText}>
            {uploadingProof ? t('uploadingMedia') : proofMediaId ? t('retakePhoto') : t('addPhoto')}
          </Text>
        </Pressable>
        {proofMediaId ? <StatusChip label={t('photoAttached')} tone="success" /> : null}
        {error ? (
          <Text style={styles.errorText} testID="receiving-error">
            {error}
          </Text>
        ) : null}
        <BigActionButton
          label={t('saveReceiving')}
          onPress={() => void onSave()}
          loading={submitting}
          testID="receiving-save"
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
  lineCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  lineName: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lineChips: {
    flexDirection: 'row',
    gap: spacing.xs,
    flexWrap: 'wrap',
  },
  fieldLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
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
    fontSize: typography.body,
    fontWeight: '700',
  },
  sumTextBalanced: {
    color: colors.success,
  },
  sumTextOff: {
    color: colors.warning,
  },
  proofButton: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.brand,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  proofButtonPressed: {
    backgroundColor: colors.brandLight,
  },
  proofButtonText: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.brand,
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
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

export default ReceivingView;
