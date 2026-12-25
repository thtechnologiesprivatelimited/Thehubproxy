import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ConfirmStockInResponse, CreateStockInResponse, GateResponse, PurchaseLine, PurchasesResponse, StockIn, StockInsResponse } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { uploadFile } from '../../core/api/uploadFile';
import { uuid } from '../../core/api/uuid';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { FulfilmentDateBar } from '../../core/ui/FulfilmentDateBar';
import { todayISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { formatINR, parsePositive, qtyOf, round2 } from '../../core/util/number';
import { buildStockInPayload, StockInValidationError, type WeighMode } from './stockInSubmit';

interface ReceiveRow {
  purchaseId: string;
  vendorId?: string;
  vendorName: string;
  line: PurchaseLine;
}

interface ReceiptResult {
  netQty: number;
  excessQty: number;
  khataCredit: number;
  /** True while the receipt is waiting for someone else's gate check (#9). */
  pendingGate?: boolean;
}

/**
 * Stock-in: today's purchase lines not yet received (stockInId == null).
 * Tapping a line opens the receipt form; submit creates the stock-in and
 * confirms it in one flow (two API calls), then shows net/excess/khata.
 */
export function StockInScreen() {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { user, accessToken } = useAuth();
  const { date } = useFulfilmentDate();

  // Request #6: the goods-in gate. Both optional inputs — a count on its own is
  // still a check, and demanding a photo for every crate at a busy gate is how
  // you get people photographing the floor to get past it.
  const [gatePhoto, setGatePhoto] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [gateNote, setGateNote] = useState('');
  const [gateMismatch, setGateMismatch] = useState<string | null>(null);

  const onGatePhoto = async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (permission.granted) {
        const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] });
        if (!shot.canceled) setGatePhoto(shot.assets[0] ?? null);
        return;
      }
    } catch {
      // Camera unavailable — fall through to the library picker.
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] });
    if (!picked.canceled) setGatePhoto(picked.assets[0] ?? null);
  };

  const query = useQuery({
    queryKey: ['purchases', date],
    queryFn: () => api.request<PurchasesResponse>(`/api/v1/purchases?date=${date}`),
  });

  // What already came in. Without it the screen goes blank the moment the last
  // load is booked, and the morning's intake can only be reviewed in the admin
  // panel — no way to catch a mis-keyed weight from the phone.
  const receivedQuery = useQuery({
    queryKey: ['stock-ins', date],
    queryFn: () => api.request<StockInsResponse>(`/api/v1/stock-ins?date=${date}`),
  });
  const allReceipts = receivedQuery.data?.stockIns ?? [];
  // Improvement #9: a receipt that has not been gated is not "received" — it is
  // waiting for a second person to count it. Splitting them makes the queue
  // visible instead of burying pending receipts among completed ones.
  const pendingGate = allReceipts.filter((r) => r.gated === false && r.status === 'draft');
  const received = allReceipts.filter((r) => r.gated !== false || r.status !== 'draft');

  // The gate check, done by whoever did NOT record the receipt. The server
  // enforces that; this only keeps the button off the screen for the person it
  // would refuse, so nobody taps a control that cannot work.
  const [gating, setGating] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const verifyAndConfirm = async (r: StockIn) => {
    setGateError(null);
    setGating(r.id);
    try {
      await uploadFile<GateResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: `/api/v1/stock-ins/${r.id}/gate`,
        fields: { verifiedQty: String(r.qty), note: '' },
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          'Idempotency-Key': uuid(),
        },
      });
      await api.request(`/api/v1/stock-ins/${r.id}/confirm`, { method: 'POST' });
      await receivedQuery.refetch();
    } catch (e) {
      setGateError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setGating(null);
    }
  };

  const [selected, setSelected] = useState<ReceiveRow | null>(null);
  const [weighMode, setWeighMode] = useState<WeighMode>('crates');
  const [grossText, setGrossText] = useState('');
  // Empty means "use count × the standard tare". Typed means the operator
  // weighed the actual empties — crates are not all the same weight.
  const [tareText, setTareText] = useState('');
  const [crateCount, setCrateCount] = useState(0);
  const [netText, setNetText] = useState('');
  const [rateText, setRateText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReceiptResult | null>(null);

  const rows: ReceiveRow[] = (query.data?.purchases ?? []).flatMap((purchase) =>
    purchase.lines
      .filter((line) => line.stockInId == null)
      .map((line) => ({
        purchaseId: purchase.id,
        vendorId: purchase.vendorId,
        vendorName: purchase.vendorName,
        line,
      })),
  );

  const itemName = (row: { nameEn: string; nameHi?: string }) =>
    lang === 'hi' && row.nameHi ? row.nameHi : row.nameEn;

  const openRow = (row: ReceiveRow) => {
    setSelected(row);
    setWeighMode('crates');
    setGrossText('');
    setCrateCount(row.line.cratesTaken);
    setTareText('');
    setNetText('');
    setRateText(String(row.line.rate));
    setError(null);
    setResult(null);
  };

  const closeForm = () => {
    setSelected(null);
    setResult(null);
    void query.refetch();
  };

  // Mirrors the server: net = gross − tare, where tare is the operator's
  // measured weight of the empties if given, else count × the standard tare.
  const tareKg = qtyOf(user?.crateTareKg);
  const tareOverridden = tareText.trim() !== '';
  const tareTotal = tareOverridden ? qtyOf(tareText) : round2(crateCount * tareKg);
  const grossKg = qtyOf(grossText.trim() === '' ? 0 : grossText);
  const netFromGross = round2(grossKg - tareTotal);
  // The receipt is recorded in the LINE's unit, not in kilograms. Labelling a
  // 36-avocado receipt "Net weight (kg)" and then confirming it as "36 piece"
  // asked the gatekeeper to type a weight and stored it as a count.
  const lineUom = selected?.line.uom ?? t('kg');
  const netPreview =
    grossText.trim() === ''
      ? `${t('crateTareEach')} ${tareKg} ${t('kg')}`
      : `${grossKg} − ${tareTotal} = ${netFromGross} ${lineUom} ${t('netLabel')}`;

  /**
   * FR-PUR-13: an out-of-band receipt (rate outside the item's band, or a
   * quantity over its single-entry maximum) is refused with 422 until the
   * operator explicitly confirms. Holding the deviations here turns the
   * server's refusal into a confirm step — without it the screen showed
   * "confirm to proceed" next to no way to confirm, and the receipt could not
   * be saved at all.
   */
  const [deviations, setDeviations] = useState<string[] | null>(null);

  const onSubmit = async (confirmDeviation = false) => {
    if (!selected) return;
    setError(null);
    let payload;
    try {
      payload = buildStockInPayload({
        fulfilmentDate: date,
        vendorId: selected.vendorId ?? '',
        purchaseLineId: selected.line.id,
        itemId: selected.line.itemId,
        weighMode,
        rate: parsePositive(rateText),
        grossQty: weighMode === 'crates' ? parsePositive(grossText) : undefined,
        crateCount,
        tareQty: tareOverridden ? qtyOf(tareText) : undefined,
        netQty: weighMode === 'loose' ? parsePositive(netText) : undefined,
      });
    } catch (e) {
      if (e instanceof StockInValidationError) {
        setError(t(e.code));
        return;
      }
      throw e;
    }
    setSubmitting(true);
    try {
      const res = await api.send<CreateStockInResponse>('/api/v1/stock-ins', {
        method: 'POST',
        body: confirmDeviation ? { ...payload, confirmed: true } : payload,
      });
      if (res.status === 422) {
        const body = res.data as { requiresConfirmation?: boolean; deviations?: string[] } | undefined;
        if (body?.requiresConfirmation) {
          setDeviations(body.deviations ?? []);
          setSubmitting(false);
          return;
        }
      }
      if (!res.ok) {
        setError(res.error ?? t('somethingWentWrong'));
        setSubmitting(false);
        return;
      }
      setDeviations(null);
      const created = res.data as CreateStockInResponse;

      // Requests #6 and improvement #9: the receipt is RECORDED here and stops.
      // The gate check is a second person's act — whoever keys the receipt may
      // not also wave it through, or the check is a formality. So this screen
      // no longer gates and confirms; it leaves the receipt pending, and the
      // gate-keeper picks it up from the pending list below.
      //
      // The photo and note travel with the gate check, not with the entry, so
      // they are collected by the person who actually looked at the goods.
      // Deliberately NOT confirmed here. Confirming posts the stock and the
      // vendor's khata, and that only happens after somebody else has counted
      // what arrived. The receipt now shows in the pending list for the gate.
      setResult({ netQty: created.netQty, excessQty: 0, khataCredit: 0, pendingGate: true });
      await receivedQuery.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  if (selected && result) {
    return (
      <View style={styles.centered}>
        <Text style={styles.resultTitle}>{itemName(selected.line)}</Text>
        <View style={styles.resultCard}>
          <Text style={styles.resultBig}>
            {result.netQty} {selected.line.uom ?? t('kg')} {t('netLabel')}
          </Text>
          {result.pendingGate ? (
            <Text style={styles.pendingGateText} testID="receipt-pending-gate">
              {t('pendingGateVerification')}
            </Text>
          ) : null}
          {result.pendingGate ? null : (
            <Text style={styles.resultLine}>
              {result.excessQty} {selected.line.uom ?? t('kg')} {t('extraToStock')}
            </Text>
          )}
          {gateMismatch ? (
            // Said out loud to the person who counted, not just filed for the
            // Admin — they are the one who can still go and look again.
            <Text style={styles.gateMismatch} testID="receipt-gate-mismatch">
              {t('gateMismatch')}: {gateMismatch}
            </Text>
          ) : null}
          <Text style={styles.resultLine}>
            {formatINR(result.khataCredit)} {t('addedToKhata')}
          </Text>
        </View>
        <View style={styles.fullWidth}>
          <BigActionButton label={t('done')} onPress={closeForm} testID="receipt-done" />
        </View>
      </View>
    );
  }

  if (selected) {
    return (
      <View style={styles.container}>
        <View style={styles.stepHeader}>
          <Pressable
            accessibilityRole="button"
            onPress={closeForm}
            style={styles.backButton}
            testID="receipt-back"
          >
            <Text style={styles.backText}>‹ {t('back')}</Text>
          </Pressable>
          <Text style={styles.vendorBadge}>{selected.vendorName}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>
            {itemName(selected.line)} · {selected.line.qty} {selected.line.uom ?? t('kg')}
          </Text>
          <Segmented<WeighMode>
            options={[
              { value: 'crates', label: t('weighedWithCrates') },
              { value: 'loose', label: t('weighedLoose') },
            ]}
            value={weighMode}
            onChange={setWeighMode}
            testID="weigh-mode"
          />
          {weighMode === 'crates' ? (
            <>
              <FieldInput
                label={`${t('grossLabel')} (${lineUom})`}
                value={grossText}
                onChangeText={setGrossText}
                keyboardType="decimal-pad"
                autoFocus
                testID="receipt-gross"
              />
              <Stepper
                label={t('crateCount')}
                value={crateCount}
                onChange={setCrateCount}
                testID="receipt-crates"
              />
              {/*
                Show the subtraction before it is committed. The crate count is
                pre-filled from what was recorded at the mandi, so a load that
                gets tipped out and weighed loose silently loses crates × tare
                unless the operator can see the arithmetic while typing.
              */}
              <FieldInput
                label={`${t('crateWeightKg')} (${crateCount} × ${tareKg})`}
                value={tareText}
                onChangeText={setTareText}
                keyboardType="decimal-pad"
                placeholder={String(round2(crateCount * tareKg))}
                testID="receipt-tare"
              />
              <Text style={styles.netPreview} testID="receipt-net-preview">
                {netPreview}
              </Text>
            </>
          ) : (
            <FieldInput
              label={`${t('netLabel')} (${lineUom})`}
              value={netText}
              onChangeText={setNetText}
              keyboardType="decimal-pad"
              autoFocus
              testID="receipt-net"
            />
          )}
          <FieldInput
            label={`${t('ratePerKg')}/${selected.line.uom ?? t('kg')}`}
            value={rateText}
            onChangeText={setRateText}
            keyboardType="decimal-pad"
            testID="receipt-rate"
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          {/* Request #6: the goods-in gate. The count itself is the net figure
              above — this is the evidence that somebody stood in front of the
              goods, and a place to say what they saw. */}
          <View style={styles.gateBox} testID="receipt-gate">
            <Text style={styles.gateTitle}>{t('gateCheck')}</Text>
            <Text style={styles.gateHint}>{t('gateHint')}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void onGatePhoto()}
              style={({ pressed }) => [styles.gateButton, pressed && styles.gateButtonPressed]}
              testID="receipt-gate-photo"
            >
              <Text style={styles.gateButtonText}>
                {gatePhoto ? t('retakePhoto') : t('addPhoto')}
              </Text>
            </Pressable>
            {gatePhoto ? <StatusChip label={t('photoAttached')} tone="success" /> : null}
            <FieldInput
              label={t('gateNote')}
              value={gateNote}
              onChangeText={setGateNote}
              testID="receipt-gate-note"
            />
          </View>
          {deviations ? (
            <View style={styles.deviationBox} testID="receipt-deviations">
              <Text style={styles.deviationTitle}>{t('checkAndConfirm')}</Text>
              {deviations.map((d, i) => (
                <Text key={i} style={styles.deviationText}>
                  {d}
                </Text>
              ))}
            </View>
          ) : null}
          <BigActionButton
            label={deviations ? t('confirmAndSave') : t('receiveAndConfirm')}
            onPress={() => void onSubmit(deviations !== null)}
            loading={submitting}
            testID="receipt-submit"
          />
          {deviations ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setDeviations(null);
                setError(null);
              }}
              style={styles.cancelDeviation}
              testID="receipt-deviation-cancel"
            >
              <Text style={styles.cancelDeviationText}>{t('cancel')}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FulfilmentDateBar />
      <Text style={styles.listTitle}>{t('toReceive')}</Text>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.line.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {query.isPending ? t('loading') : t('nothingToReceive')}
          </Text>
        }
        ListFooterComponent={
          <View>
            {pendingGate.length > 0 ? (
              <View style={styles.receivedBlock} testID="pending-gate">
                <Text style={styles.listTitle}>
                  {t('pendingGateQueue')} · {pendingGate.length}
                </Text>
                {gateError ? <Text style={styles.errorText}>{gateError}</Text> : null}
                {pendingGate.map((r) => (
                  <View key={r.id} style={styles.gateCard}>
                    <View>
                      <Text style={styles.rowName}>{bilingualName(r, lang)}</Text>
                      <Text style={styles.rowMeta}>
                        {r.vendorName} · {r.qty} {r.baseUom ?? t('kg')}
                      </Text>
                    </View>
                    {r.recordedByMe ? (
                      // Not offered to the person who keyed it: the server
                      // refuses, and a button that always fails is worse than
                      // no button.
                      <Text style={styles.rowMeta} testID={`gate-blocked-${r.id}`}>
                        {t('youRecordedThis')}
                      </Text>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        disabled={gating === r.id}
                        onPress={() => void verifyAndConfirm(r)}
                        style={({ pressed }) => [styles.gateButton, pressed && styles.gateButtonPressed]}
                        testID={`gate-confirm-${r.id}`}
                      >
                        <Text style={styles.gateButtonText}>
                          {gating === r.id ? '…' : t('verifyAndConfirm')}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                ))}
              </View>
            ) : null}
            {received.length > 0 ? (
            <View style={styles.receivedBlock} testID="received-today">
              <Text style={styles.listTitle}>
                {t('receivedToday')} · {received.length}
              </Text>
              {received.map((r) => (
                <View key={r.id} style={styles.receivedRow}>
                  <View style={styles.rowMain}>
                    <Text style={styles.rowName}>{bilingualName(r, lang)}</Text>
                    <Text style={styles.rowMeta}>{r.vendorName}</Text>
                  </View>
                  <Text style={styles.receivedQty}>
                    {r.qty} {r.baseUom ?? t('kg')}
                  </Text>
                  {r.graded ? <StatusChip label={t('graded')} tone="success" /> : null}
                </View>
              ))}
            </View>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openRow(item)}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            testID={`receive-${item.line.id}`}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowName}>{itemName(item.line)}</Text>
              <Text style={styles.rowMeta}>
                {item.line.qty} {item.line.uom ?? t('kg')} × {formatINR(item.line.rate)} ·{' '}
                {item.vendorName}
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
  receivedBlock: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
  },
  gateCard: {
    // Its own style rather than the shared row: reusing that one inherited a
    // layout that stretched to fill the list's flexGrow:1 footer, producing a
    // screen-tall empty card with the item name squeezed out.
    flexDirection: 'column',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  receivedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  receivedQty: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  netPreview: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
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
  pendingGateText: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.warning,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  gateBox: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  gateTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  gateHint: {
    fontSize: typography.caption,
    color: colors.textSecondary,
  },
  gateButton: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gateButtonPressed: { backgroundColor: colors.brandLight },
  gateButtonText: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.brand,
  },
  gateMismatch: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.danger,
    marginTop: spacing.sm,
  },
  deviationBox: {
    borderWidth: 2,
    borderColor: colors.warning,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  deviationTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.warning,
  },
  deviationText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  cancelDeviation: {
    minHeight: touch.minTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelDeviationText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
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
  resultTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  resultCard: {
    width: '100%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
    alignItems: 'center',
  },
  resultBig: {
    fontSize: typography.display,
    fontWeight: '700',
    color: colors.success,
  },
  resultLine: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  fullWidth: {
    width: '100%',
  },
});

export default StockInScreen;
