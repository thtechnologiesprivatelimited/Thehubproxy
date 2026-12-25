import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import {
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { AwaitingDelivery, AwaitingResponse, GatePassResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { uploadFile } from '../../core/api/uploadFile';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { FieldInput } from '../../core/ui/FieldInput';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { formatINR } from '../../core/util/number';
import {
  buildGatePassFields,
  EMPTY_DRAFT,
  GatePassValidationError,
  goodQty,
  ISSUE_KINDS,
  willRaiseTicket,
  type GatePassDraft,
} from './gatePassSubmit';

/**
 * The Gate Pass — receiving a delivery in one act.
 *
 * Replaces Stock In, which took three: somebody keyed a draft against a
 * purchase line, somebody else counted it, and then it was confirmed. The draft
 * was a person re-typing a prediction the system had already made.
 *
 * Here the gatekeeper works a list of what was bought and has not arrived, and
 * records what actually turned up. Two things that shape the screen:
 *
 *   - The EXPECTED figure is shown but never pre-filled into the count. A
 *     pre-filled field is a field people confirm without looking, and the whole
 *     control exists because somebody might be claiming more than they bought.
 *
 *   - A problem never blocks the next line. Mark it, save, move on. A gate that
 *     stops dead on the first short pallet is a gate people stop using.
 */
export default function GatePassScreen() {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { accessToken } = useAuth();
  const { date } = useFulfilmentDate();

  const [selected, setSelected] = useState<AwaitingDelivery | null>(null);
  const [draft, setDraft] = useState<GatePassDraft>(EMPTY_DRAFT);
  const [photos, setPhotos] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<GatePassResponse | null>(null);

  const query = useQuery({
    queryKey: ['gate-pass', date],
    queryFn: () => api.request<AwaitingResponse>(`/api/v1/gate-pass?date=${date}`),
  });
  const rows = useMemo(() => query.data?.awaiting ?? [], [query.data]);

  const openLine = (row: AwaitingDelivery) => {
    setSelected(row);
    // Deliberately NOT seeded from the expected quantity. A field already
    // holding the right answer is a field nobody counts against.
    setDraft(EMPTY_DRAFT);
    setPhotos([]);
    setError(null);
    setDone(null);
  };

  const addPhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm.granted) {
        const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] });
        if (!shot.canceled && shot.assets[0]) setPhotos((p) => [...p, shot.assets[0]]);
        return;
      }
    } catch {
      // Camera unavailable — fall through to the library picker.
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] });
    if (!picked.canceled && picked.assets[0]) setPhotos((p) => [...p, picked.assets[0]]);
  };

  const submit = async (useDraft: GatePassDraft = draft) => {
    if (!selected) return;
    let fields: Record<string, string>;
    try {
      fields = buildGatePassFields(useDraft);
    } catch (e) {
      setError(e instanceof GatePassValidationError ? e.message : t('somethingWentWrong'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // One request: the photographs ride with the count, because a two-step
      // "record, then attach" leaves receipts with no evidence whenever the
      // second call is forgotten — and the evidence is the whole point on a
      // disputed delivery.
      const res = await uploadFile<GatePassResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: `/api/v1/gate-pass/${selected.purchaseLineId}`,
        files: photos.map((p, i) => ({
          uri: p.uri,
          name: p.fileName ?? `gate-${i + 1}.jpg`,
          type: p.mimeType ?? 'image/jpeg',
        })),
        fields,
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      });
      setDone(res);
      setSelected(null);
      await query.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setBusy(false);
    }
  };

  /**
   * "It all arrived, as ordered" in one tap.
   *
   * The fields below are deliberately NOT pre-filled — a box already holding
   * the right answer is a box nobody counts against, and a short delivery then
   * goes unnoticed. This keeps that, because it is not a pre-fill: it is a
   * button the gatekeeper presses, an explicit claim that what is on the lorry
   * matches the order. The typing goes; the assertion stays.
   *
   * Everything else — a short load, damage, wrong item — still goes through the
   * fields, which is where the counting matters and where a ticket is raised.
   */
  const confirmAsExpected = () => {
    if (!selected) return;
    void submit({
      ...EMPTY_DRAFT,
      receivedQty: String(selected.expectedQty),
      damagedQty: '0',
      // Crates are counted, not implied: the vendor's crate balance is a real
      // debt and guessing it would quietly write off returnable stock.
      crateCount: draft.crateCount,
    });
  };

  // ---------------------------------------------------------------- the form
  if (selected) {
    const good = goodQty(draft);
    const warns = willRaiseTicket(draft, selected.expectedQty);
    return (
      <ScrollView style={styles.container} contentContainerStyle={styles.formPad}>
        <Pressable accessibilityRole="button" onPress={() => setSelected(null)} style={styles.back}>
          <Text style={styles.backText}>‹ {t('back')}</Text>
        </Pressable>

        <Text style={styles.itemName}>{bilingualName(selected, lang)}</Text>
        <Text style={styles.vendorLine}>
          {selected.vendorName} · {formatINR(Number(selected.rate))}/{selected.uom}
        </Text>

        <View style={styles.expectedBox}>
          <Text style={styles.expectedValue}>
            {t('expected')} {selected.expectedQty} {selected.uom}
          </Text>
          <Text style={styles.expectedNote}>
            {t('boughtBy')} {selected.boughtBy || '—'}
          </Text>
        </View>

        <BigActionButton
          label={
            busy
              ? t('saving')
              : `${t('confirmAsExpected')} — ${selected.expectedQty} ${selected.uom}`
          }
          onPress={confirmAsExpected}
          disabled={busy}
          testID="gate-confirm-expected"
        />
        <Text style={styles.confirmHint}>{t('confirmAsExpectedHint')}</Text>

        <FieldInput
          label={`${t('actuallyArrived')} (${selected.uom})`}
          value={draft.receivedQty}
          onChangeText={(v) => setDraft({ ...draft, receivedQty: v })}
          keyboardType="decimal-pad"
          autoFocus
          testID="gate-received"
        />
        <FieldInput
          label={`${t('ofWhichDamaged')} (${selected.uom})`}
          value={draft.damagedQty}
          onChangeText={(v) => setDraft({ ...draft, damagedQty: v })}
          keyboardType="decimal-pad"
          testID="gate-damaged"
        />
        {draft.receivedQty.trim() !== '' ? (
          // Show the subtraction rather than leaving the gatekeeper to trust
          // it: this is the number that becomes stock.
          <Text style={styles.goodLine} testID="gate-good-preview">
            {t('entersStock')} {good} {selected.uom}
          </Text>
        ) : null}

        <Stepper
          label={t('crateCount')}
          value={Number(draft.crateCount || 0)}
          onChange={(n) => setDraft({ ...draft, crateCount: String(n) })}
          testID="gate-crates"
        />

        <Text style={styles.fieldLabel}>{t('whatWasWrong')}</Text>
        <View style={styles.kindRow}>
          {ISSUE_KINDS.map((k) => {
            const on = draft.issueKind === k.value;
            return (
              <Pressable
                key={k.value}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setDraft({ ...draft, issueKind: on ? '' : k.value })}
                style={[styles.kindChip, on && styles.kindChipOn]}
                testID={`gate-kind-${k.value}`}
              >
                <Text style={[styles.kindText, on && styles.kindTextOn]}>{k.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <FieldInput
          label={t('remarks')}
          value={draft.remarks}
          onChangeText={(v) => setDraft({ ...draft, remarks: v })}
          testID="gate-remarks"
        />

        <Text style={styles.fieldLabel}>{t('photos')}</Text>
        <View style={styles.photoRow}>
          {photos.map((p, i) => (
            <Image key={p.uri} source={{ uri: p.uri }} style={styles.thumb} accessibilityLabel={`Photo ${i + 1}`} />
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() => void addPhoto()}
            style={styles.addPhoto}
            testID="gate-add-photo"
          >
            <Text style={styles.addPhotoText}>+</Text>
          </Pressable>
        </View>

        {warns ? (
          // Said before saving, not after. The gatekeeper is not being asked to
          // judge it — only to know that somebody will.
          <Text style={styles.ticketWarn} testID="gate-ticket-warning">
            {t('willRaiseTicket')}
          </Text>
        ) : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <BigActionButton
          label={busy ? t('saving') : t('recordArrival')}
          onPress={busy ? () => undefined : () => void submit()}
          testID="gate-submit"
        />
      </ScrollView>
    );
  }

  // ---------------------------------------------------------------- the list
  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      {done ? (
        <View style={styles.doneBanner}>
          <Text style={styles.doneText}>
            {t('entersStock')} {done.enteredStock} {done.baseUom}
            {done.ticketId ? ` · ${t('reportedToAdmin')}` : ''}
          </Text>
        </View>
      ) : null}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.purchaseLineId}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <View style={styles.centered}>
            <ListPlaceholder query={query} empty={t('nothingToReceive')} />
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Receive ${item.nameEn}`}
            onPress={item.boughtByMe ? undefined : () => openLine(item)}
            style={({ pressed }) => [styles.row, pressed && !item.boughtByMe && styles.rowPressed]}
            testID={`gate-line-${item.purchaseLineId}`}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowName}>{bilingualName(item, lang)}</Text>
              <Text style={styles.rowMeta}>
                {item.vendorName} · {t('expected')} {item.expectedQty} {item.uom}
              </Text>
              {item.boughtByMe ? (
                // Said here rather than discovered as a 403 after the form is
                // filled in: whoever bought it may not receive it.
                <Text style={styles.blockedMeta}>{t('youBoughtThis')}</Text>
              ) : null}
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  list: { padding: spacing.md, gap: spacing.sm },
  formPad: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  centered: { alignItems: 'center', paddingVertical: spacing.xl },
  emptyText: { fontSize: typography.body, color: colors.textSecondary, textAlign: 'center' },
  row: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  rowPressed: { backgroundColor: colors.brandLight },
  rowMain: { gap: 2 },
  rowName: { fontSize: typography.title, color: colors.textPrimary },
  rowMeta: { fontSize: typography.body, color: colors.textSecondary },
  blockedMeta: { fontSize: typography.body, color: colors.warning },
  back: { paddingVertical: spacing.sm },
  backText: { fontSize: typography.title, color: colors.brand },
  itemName: { fontSize: typography.display, color: colors.textPrimary },
  vendorLine: { fontSize: typography.body, color: colors.textSecondary },
  confirmHint: {
    fontSize: typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  expectedBox: {
    backgroundColor: colors.brandLight,
    borderRadius: radius.md,
    padding: spacing.md,
    marginVertical: spacing.sm,
  },
  expectedValue: { fontSize: typography.title, color: colors.brandDark },
  expectedNote: { fontSize: typography.body, color: colors.textSecondary },
  goodLine: { fontSize: typography.title, color: colors.brandDark },
  fieldLabel: { fontSize: typography.body, color: colors.textSecondary, marginTop: spacing.sm },
  kindRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kindChip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    // Generous: tapped with a thumb, at a gate, in a hurry.
    paddingVertical: 10,
  },
  kindChipOn: { backgroundColor: colors.warning, borderColor: colors.warning },
  kindText: { fontSize: typography.body, color: colors.textPrimary },
  kindTextOn: { color: '#FFFFFF', fontWeight: '600' },
  photoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  thumb: { width: 72, height: 72, borderRadius: radius.sm },
  addPhoto: {
    width: 72,
    height: 72,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addPhotoText: { fontSize: typography.display, color: colors.brand },
  ticketWarn: { fontSize: typography.body, color: colors.warning, marginTop: spacing.sm },
  errorText: { fontSize: typography.body, color: colors.danger, marginTop: spacing.sm },
  doneBanner: {
    backgroundColor: colors.brandLight,
    padding: spacing.md,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    borderRadius: radius.md,
  },
  doneText: { fontSize: typography.body, color: colors.brandDark },
});
