import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MediaResponse, StockCurrentResponse, WorkOrderLineStatus } from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { uploadFile } from '../../core/api/uploadFile';
import { uuid } from '../../core/api/uuid';
import { useAuth } from '../../core/auth/AuthContext';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { appOutbox } from '../../core/outbox/appOutbox';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { parseNonNegative, qtyOf, round2, round3 } from '../../core/util/number';
import { isPackedOrBeyond } from './lineStatus';
import { packBaseFactor, isPackView, packSizeLabel } from './packMath';
import type { PackArticle } from './articles';
import { distributePacking } from './distribute';
import { submitPacking, type PackingPayload } from './packingSubmit';

/**
 * Pick a photo or a short video — camera first (what a packer at the bench
 * wants), library as the fallback when there is no camera permission. Mirrors
 * the grading video flow.
 */
async function pickMedia(kind: 'video' | 'photo'): Promise<ImagePicker.ImagePickerAsset | null> {
  const mediaTypes: ImagePicker.MediaType[] = kind === 'video' ? ['videos'] : ['images'];
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (permission.granted) {
      const shot = await ImagePicker.launchCameraAsync(
        kind === 'video' ? { mediaTypes, videoMaxDuration: 120 } : { mediaTypes },
      );
      return shot.canceled ? null : (shot.assets[0] ?? null);
    }
  } catch {
    // Camera unavailable — fall through to the library picker.
  }
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes });
  return picked.canceled ? null : (picked.assets[0] ?? null);
}

type Phase = 'entry' | 'saved' | 'queued';

/**
 * Packing entry for one compiled ARTICLE — an item on a channel at one pack
 * size, packed in one go across every store that ordered it. The packer enters
 * one set of figures (input/good/waste/short) with a live sum-vs-input check;
 * on save they are fanned out across the article's per-store work-order lines
 * (distributePacking) and submitted offline-first (network failure → outbox →
 * "saved on phone"). The store split is then confirmed later in Dispatch.
 */
export function PackingLineView({
  article,
  onClose,
}: {
  article: PackArticle;
  onClose: () => void;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { accessToken } = useAuth();

  const alreadyPacked = isPackedOrBeyond(article.status);
  const [phase, setPhase] = useState<Phase>(alreadyPacked ? 'saved' : 'entry');
  const [lineStatus, setLineStatus] = useState<WorkOrderLineStatus>(article.status);

  const [inputText, setInputText] = useState('');
  const [goodText, setGoodText] = useState('');
  const [wasteText, setWasteText] = useState('');
  const [shortText, setShortText] = useState('');
  // Wastage and shortage carry DISTINCT reason codes (FR-PCK-05).
  const [wastageReason, setWastageReason] = useState('');
  const [shortageReason, setShortageReason] = useState('');
  const [topUpText, setTopUpText] = useState('');
  // Which way the packer chose to settle a short line. Null means they have not
  // decided yet, and saving stays blocked until they do — a short delivery
  // should never be the result of nobody looking at the screen.
  const [shortChoice, setShortChoice] = useState<'stock' | 'proceed' | null>(null);
  // Coerce at the seam: packCount is null when no pack count was set, and a
  // null flowing into the stepper rendered an empty box that quietly became 1
  // on the first tap (null + 1 === 1 in JS).
  const [packs, setPacks] = useState(0);
  const insets = useSafeAreaInsets();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Optional photo/video evidence for a waste/shortage, mirroring grading video.
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [mediaKind, setMediaKind] = useState<'video' | 'photo' | null>(null);
  const [uploading, setUploading] = useState(false);
  // Set once a packed line has been reopened for correction: its packing is
  // undone on the server, so the form treats it as freshly assigned again.
  const [reopened, setReopened] = useState(false);

  // Reopen a packed article for editing: reverse every store line's packing so
  // the whole article can be entered again. The server restores stock and undoes
  // the output per line; only lines that were actually packed are reopened.
  const onReopen = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const packedLines = article.lines.filter((l) => isPackedOrBeyond(l.status));
      for (const l of packedLines) {
        await api.request(`/api/v1/work-order-lines/${l.id}/reopen`, { method: 'POST' });
      }
      setReopened(true);
      setLineStatus('assigned');
      setPhase('entry');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  const title = bilingualName(article, lang);

  // The packer works in PACKS whenever the article has a pack size — the
  // channel link's pack_qty (e.g. 0.265 kg → "265 g"), or a count item's
  // kgPerPack. The app converts to the item's base unit for the ledger via the
  // factor (base units per pack; 1 for a plain weighed item that has no pack).
  // packMath is the single source of truth so this screen and the list agree.
  const packMode = isPackView(article);
  const missingPackWeight = article.uomMode === 'pack' && !packMode;
  const factor = packBaseFactor(article); // base units (kg/piece) per display unit
  const packSize = packSizeLabel(article);
  // Outside pack mode the number is in the item's own base unit — 'kg' only for
  // weighed produce. Avocados are counted in pieces and read "5 kg" otherwise.
  const unitLabel = packMode ? t('packs') : (article.baseUom ?? t('kg'));
  const targetDisplay = round3(qtyOf(article.targetQty) / factor);
  // A reopened line has had its packing undone, so nothing is packed against it.
  const packedDisplay = reopened ? 0 : round3(qtyOf(article.packedQty) / factor);

  // What this line still owes, in display units. The button offers exactly
  // this, so a part-packed line tops up rather than double-counting.
  const remainingTarget = Math.max(0, round3(targetDisplay - packedDisplay));

  const input = parseNonNegative(inputText) ?? 0;
  const good = parseNonNegative(goodText) ?? 0;
  const waste = parseNonNegative(wasteText) ?? 0;
  const short = parseNonNegative(shortText) ?? 0;
  const sum = round2(good + waste + short);
  const balanced = input > 0 && Math.abs(sum - input) <= 0.01;
  const needsReason = waste > 0 || short > 0;

  // Catch-weight (FR-ITM-15): the weight per pack should sit within
  // nominalPackWeight ± weightVariancePct. Non-blocking — the packer decides;
  // we only flag drift so a mis-weighed pack gets a second look.
  const totalGoodKg = round3(good * factor);
  const packsMade = typeof packs === 'number' ? packs : 0;
  const nominalPack = Number(article.nominalPackWeight ?? 0);
  const catchPerPack =
    article.catchWeight && nominalPack > 0 && packsMade > 0 && totalGoodKg > 0
      ? totalGoodKg / packsMade
      : null;
  // A missing tolerance used to read as 0%, which made the test "does this pack
  // weigh its nominal figure to the gram" — true of no fresh produce, so it
  // warned on every pack until the floor stopped reading the warnings. The
  // server now requires a tolerance whenever catch weight is on; this keeps
  // older rows quiet rather than deafening.
  const catchVariancePct = Number(article.weightVariancePct ?? 0);
  const catchOffTolerance =
    catchPerPack != null &&
    catchVariancePct > 0 &&
    Math.abs(catchPerPack - nominalPack) > nominalPack * (catchVariancePct / 100);

  /*
   * Topping the order back up after a loss.
   *
   * When produce is wasted or comes up short, the good quantity no longer
   * covers what the store ordered. Rather than send a short box, the packer can
   * draw the difference from stock on hand. The server insists that
   * good + wastage + shortage == input, so the top-up is added to BOTH input and
   * good: more was taken off the shelf, and more was packed. The loss figures
   * stay untouched, so wastage reporting is not quietly diluted by the fix.
   *
   * Only offered when there is actually a loss AND the line is still under its
   * target — no point prompting when the order is already whole.
   */
  const stockQuery = useQuery({
    queryKey: ['stock-current'],
    queryFn: () => api.request<StockCurrentResponse>('/api/v1/stock/current'),
    enabled: needsReason,
  });
  const onHand = round3(
    qtyOf(
      stockQuery.data?.stock.find((r) => r.itemId === article.itemId)?.byGrade[
        article.grade as 'A' | 'B'
      ],
    ) / factor,
  );
  const shortfall = round3(Math.max(targetDisplay - good, 0));
  const canTopUp = needsReason && shortfall > 0;
  // How much of the shortfall the shelf can actually cover. Offering more than
  // exists would just fail at the ledger.
  const coverable = round3(Math.min(shortfall, onHand));
  const topUp = Math.min(parseNonNegative(topUpText) ?? 0, onHand);
  // Still short after whatever was taken from stock — the store gets less than
  // it ordered, and the packer must say so deliberately rather than by default.
  const stillShort = round3(Math.max(shortfall - topUp, 0));
  // Derive the input from the parts rather than rounding it separately: the
  // server demands good + wastage + shortage == input exactly, and rounding the
  // two sides independently drifts them apart on 3-decimal weights.
  const finalGood = round3(good + topUp);
  const finalInput = round3(finalGood + waste + short);

  const onAddMedia = async (kind: 'video' | 'photo') => {
    setError(null);
    let asset: ImagePicker.ImagePickerAsset | null;
    try {
      asset = await pickMedia(kind);
    } catch {
      setError(t('mediaPickFailed'));
      return;
    }
    if (!asset || !asset.uri) return; // Cancelled or no file.
    setUploading(true);
    try {
      const media = await uploadFile<MediaResponse>({
        baseUrl: process.env.EXPO_PUBLIC_API_BASE ?? '',
        path: '/api/v1/media',
        file: {
          uri: asset.uri,
          name: asset.fileName ?? (kind === 'video' ? 'packing-waste.mp4' : 'packing-waste.jpg'),
          type: asset.mimeType ?? (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
        },
        fields: { kind: kind === 'video' ? 'wastage_video' : 'photo' },
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          'Idempotency-Key': uuid(),
        },
      });
      setMediaId(media.id);
      setMediaKind(kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setUploading(false);
    }
  };

  /**
   * "Took the target, packed all of it." Fills the four figures and goes
   * through onSave, so every rule below still applies — the balance check, the
   * catch-weight flag, the reason requirements, the outbox.
   *
   * Setting state then calling onSave would read the OLD values on this render,
   * so the figures are handed over directly.
   */
  const packInFull = () => {
    setInputText(String(remainingTarget));
    setGoodText(String(remainingTarget));
    setWasteText('0');
    setShortText('0');
    void onSave({ input: remainingTarget, good: remainingTarget, waste: 0, short: 0 });
  };

  const onSave = async (override?: { input: number; good: number; waste: number; short: number }) => {
    setError(null);
    if (canTopUp && shortChoice === null) {
      setError(t('chooseHowToSettle'));
      return;
    }
    const inputQty = override ? override.input : parseNonNegative(inputText);
    const goodQty = override ? override.good : parseNonNegative(goodText);
    const wastageQty = override ? override.waste : parseNonNegative(wasteText);
    const shortageQty = override ? override.short : parseNonNegative(shortText);
    if (inputQty === null || inputQty <= 0 || goodQty === null || wastageQty === null || shortageQty === null) {
      setError(t('enterValidAmount'));
      return;
    }
    // FR-PCK-04: what the packer took must equal good + wastage + shortage.
    // Enforce it here rather than deriving inputQty from the other three — a
    // derived input can never disagree with itself, which silently defeated the
    // server-side check and let unaccounted stock leave the ledger.
    if (Math.abs(round2(goodQty + wastageQty + shortageQty) - inputQty) > 0.01) {
      setError(t('mustBalanceInput'));
      return;
    }
    const extra = canTopUp ? Math.min(parseNonNegative(topUpText) ?? 0, onHand) : 0;
    if (extra > onHand) {
      setError(t('notEnoughStock'));
      return;
    }
    const packedGood = round3(goodQty + extra);
    // The figures above are in DISPLAY units (packs for a packed item). Convert
    // the whole-article totals to the item's BASE unit (× pack size; factor = 1
    // for a plain kg item) — the same unit the store lines' targets are in — then
    // fan them out across those store lines. The top-up rides on both input and
    // good, so (input + extra) == (good + extra) + wastage + shortage still holds
    // for the article, and therefore for each line the split produces.
    const dist = distributePacking(article.lines, {
      input: round3((inputQty + extra) * factor),
      good: round3(packedGood * factor),
      waste: round3(wastageQty * factor),
      short: round3(shortageQty * factor),
      packs,
    });
    if (dist.length === 0) {
      setError(t('enterValidAmount'));
      return;
    }
    setSubmitting(true);
    // Submit each store line. Each call is offline-first (its own outbox op), so
    // a network drop mid-way queues the rest rather than losing them.
    let anyQueued = false;
    let lastStatus: WorkOrderLineStatus | null = null;
    let rejected: string | null = null;
    for (const d of dist) {
      const payload: PackingPayload = {
        inputQty: d.input,
        goodQty: d.good,
        packsProduced: d.packs,
        wastageQty: d.waste,
        shortageQty: d.short,
        ...(wastageReason.trim() && d.waste > 0 ? { reasonCode: wastageReason.trim() } : {}),
        ...(shortageReason.trim() && d.short > 0 ? { shortageReasonCode: shortageReason.trim() } : {}),
        ...(mediaId ? { mediaId } : {}),
      };
      const result = await submitPacking(api, appOutbox, d.lineId, payload);
      if (result.status === 'rejected') {
        rejected = result.message;
        break;
      }
      if (result.status === 'queued') anyQueued = true;
      else lastStatus = result.response.lineStatus;
    }
    setSubmitting(false);
    if (rejected) {
      // Actionable server messages (sum mismatch, missing reason) verbatim.
      setError(rejected);
    } else if (anyQueued) {
      setPhase('queued');
    } else {
      if (lastStatus) setLineStatus(lastStatus);
      setPhase('saved');
    }
  };

  // This screen is presented in a <Modal>, which is its own native window and
  // therefore sits OUTSIDE the route's SafeAreaView. Without the inset the
  // header draws over the status bar: "‹ Back" landed on top of the clock and
  // the grade chip on the wifi and battery icons.
  const header = (
    <View style={[styles.stepHeader, { paddingTop: insets.top + spacing.xs }]}>
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.backButton} testID="packing-back">
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      <StatusChip label={`${t('grade')} ${article.grade}`} tone="info" />
    </View>
  );

  if (phase === 'queued') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.centered}>
          <StatusChip label={t('willSync')} tone="warning" testID="packing-queued" />
          <View style={styles.fullWidth}>
            <BigActionButton label={t('done')} onPress={onClose} testID="packing-done" />
          </View>
        </View>
      </View>
    );
  }

  if (phase === 'saved') {
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{title}</Text>
          {!alreadyPacked ? <StatusChip label={t('packingSaved')} tone="success" testID="packing-saved" /> : null}
          {/* Label printing is intentionally not offered on the phone: not every
              packer's device is paired to a label printer, so the shared TSPL
              printer is driven from the admin web instead. */}
          {isPackedOrBeyond(lineStatus) ? null : (
            <StatusChip label={t('statusInProgress')} tone="info" />
          )}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          {/* A packed line can be corrected until it is dispatched: reopening it
              undoes the packing and lets the packer enter it again. */}
          {isPackedOrBeyond(lineStatus) ? (
            <BigActionButton
              label={t('editPacked')}
              onPress={() => void onReopen()}
              loading={submitting}
              testID="edit-packed"
            />
          ) : null}
          <BigActionButton label={t('done')} onPress={onClose} testID="packing-done" />
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {header}
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={styles.stepTitle}>{title}</Text>
        <Text style={styles.subTitle}>
          {t('target')}: {targetDisplay} {unitLabel}
          {packMode && packSize ? ` × ${packSize}` : ''} · {t('packed')}: {packedDisplay} {unitLabel}
          {packMode && article.packLabel
            ? ` · ${t('eachPack')}: ${article.packLabel}`
            : packMode && article.unitsPerPack
              ? ` · ${article.unitsPerPack} ${t('unitsEach')}`
              : ''}
        </Text>
        {/* The article is packed for one channel across its stores; the store
            split is confirmed later in Dispatch, so name the channel here. */}
        {article.channelName ? (
          <Text style={styles.subTitle}>
            {t('labelFor')}: {article.channelName}
            {article.storeCount > 1 ? ` · ${article.storeCount} ${t('storesLabel')}` : ''}
          </Text>
        ) : null}
        {article.prepNotes ? (
          <View style={styles.prepNotesBox}>
            <Text style={styles.prepNotesLabel}>{t('prepNotes')}</Text>
            <Text style={styles.prepNotesText}>{article.prepNotes}</Text>
          </View>
        ) : null}
        {missingPackWeight ? (
          <Text style={styles.warnText}>{t('packWeightMissing')}</Text>
        ) : null}
        {/* The common case in one tap: took the target to the bench, packed all
            of it, nothing spoiled and nothing short.

            Deliberately a BUTTON and not pre-filled fields. Pre-filling would
            make good + wastage + shortage equal input by construction, and the
            server's reconciliation check — the thing that stops unaccounted
            stock leaving the ledger — would pass without ever being tested.
            That exact bug has shipped here before (see recordPacking). A button
            is the packer asserting the figures, which is a claim the check can
            still be run against. */}
        {!alreadyPacked && remainingTarget > 0 ? (
          <>
            <BigActionButton
              label={
                submitting
                  ? t('saving')
                  : `${t('packedInFull')} — ${round3(remainingTarget)} ${unitLabel}`
              }
              onPress={packInFull}
              disabled={submitting}
              testID="packing-in-full"
            />
            <Text style={styles.packHint}>{t('packedInFullHint')}</Text>
          </>
        ) : null}

        <FieldInput
          label={`${t('inputQty')} (${unitLabel})`}
          value={inputText}
          onChangeText={setInputText}
          keyboardType="decimal-pad"
          autoFocus
          testID="packing-input"
        />
        <FieldInput
          label={`${t('goodQty')} (${unitLabel})`}
          value={goodText}
          onChangeText={setGoodText}
          keyboardType="decimal-pad"
          testID="packing-good"
        />
        <FieldInput
          label={`${t('wastageQty')} (${unitLabel})`}
          value={wasteText}
          onChangeText={setWasteText}
          keyboardType="decimal-pad"
          testID="packing-waste"
        />
        <FieldInput
          label={`${t('shortageQty')} (${unitLabel})`}
          value={shortText}
          onChangeText={setShortText}
          keyboardType="decimal-pad"
          testID="packing-short"
        />
        <View style={[styles.sumRow, balanced ? styles.sumBalanced : styles.sumOff]} testID="packing-sum">
          <Text style={[styles.sumText, balanced ? styles.sumTextBalanced : styles.sumTextOff]}>
            {t('sumLabel')}: {sum} {unitLabel} / {t('expectedLabel')}: {input} {unitLabel}
          </Text>
        </View>
        {canTopUp ? (
          <View style={styles.topUpBox} testID="packing-topup">
            <Text style={styles.topUpTitle}>
              {t('shortOfTarget')} {shortfall} {unitLabel}
            </Text>

            {/* Two ways out, stated plainly. Nothing is pre-selected: a short
                delivery has to be somebody's decision, not the default. */}
            {coverable > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setShortChoice('stock');
                  setTopUpText(String(coverable));
                }}
                style={[styles.choice, shortChoice === 'stock' && styles.choiceOn]}
                testID="packing-choice-stock"
              >
                <Text style={styles.choiceText}>
                  {t('takeFromStock')} {coverable} {unitLabel}
                </Text>
                <Text style={styles.choiceMeta}>
                  {t('onHand')} {onHand} {unitLabel}
                </Text>
              </Pressable>
            ) : (
              <Text style={styles.noStock} testID="packing-no-stock">
                {t('noStockToCover')}
              </Text>
            )}

            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setShortChoice('proceed');
                setTopUpText('');
              }}
              style={[styles.choice, shortChoice === 'proceed' && styles.choiceWarn]}
              testID="packing-choice-proceed"
            >
              <Text style={styles.choiceText}>{t('packShort')}</Text>
            </Pressable>

            {shortChoice === 'stock' ? (
              <FieldInput
                label={`${t('topUpFromStock')} (${unitLabel}) · ${t('onHand')} ${onHand}`}
                value={topUpText}
                onChangeText={setTopUpText}
                keyboardType="decimal-pad"
                testID="packing-topup-qty"
              />
            ) : null}

            {/* The warning is driven by the numbers, not by which button was
                pressed: taking only part of the shortfall from stock still
                leaves the store short, and that must say so too. */}
            {shortChoice !== null && stillShort > 0 ? (
              <Text style={styles.shortWarning} testID="packing-short-warning">
                {t('willNotFulfil')} {stillShort} {unitLabel}
              </Text>
            ) : null}
            {shortChoice === 'stock' && stillShort === 0 ? (
              <Text style={styles.topUpNote}>
                {t('target')} {finalGood} {unitLabel} · {t('inputQty')} {finalInput} {unitLabel}
              </Text>
            ) : null}
          </View>
        ) : null}
        <Stepper label={t('packsProduced')} value={packs} onChange={setPacks} min={0} testID="packing-packs" />
        {catchOffTolerance && catchPerPack != null ? (
          <Text style={styles.catchHint} testID="catch-weight-hint">
            ⚠ {t('catchWeightVariance')} (~{round3(catchPerPack)} {t('kg')}, {t('expectedLabel')}{' '}
            {nominalPack} ±{catchVariancePct}%)
          </Text>
        ) : null}
        {waste > 0 ? (
          <FieldInput
            label={t('wastageReason')}
            value={wastageReason}
            onChangeText={setWastageReason}
            testID="packing-wastage-reason"
          />
        ) : null}
        {short > 0 ? (
          <FieldInput
            label={t('shortageReason')}
            value={shortageReason}
            onChangeText={setShortageReason}
            testID="packing-shortage-reason"
          />
        ) : null}
        {needsReason ? (
          <View style={styles.mediaBox} testID="packing-media">
            <Text style={styles.mediaTitle}>{t('addEvidence')}</Text>
            {mediaId ? (
              <StatusChip
                label={mediaKind === 'video' ? t('videoAttached') : t('photoAttached')}
                tone="success"
                testID="packing-media-attached"
              />
            ) : null}
            <View style={styles.mediaButtons}>
              <Pressable
                accessibilityRole="button"
                onPress={() => void onAddMedia('photo')}
                style={[styles.mediaBtn, uploading && styles.mediaBtnDisabled]}
                disabled={uploading}
                testID="packing-add-photo"
              >
                <Text style={styles.mediaBtnText}>{t('addPhoto')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => void onAddMedia('video')}
                style={[styles.mediaBtn, uploading && styles.mediaBtnDisabled]}
                disabled={uploading}
                testID="packing-add-video"
              >
                <Text style={styles.mediaBtnText}>{t('recordVideo')}</Text>
              </Pressable>
            </View>
            {uploading ? <Text style={styles.mediaMeta}>{t('uploadingMedia')}</Text> : null}
          </View>
        ) : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <BigActionButton
          label={t('savePacking')}
          onPress={() => void onSave()}
          loading={submitting}
          testID="packing-save"
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  packHint: {
    fontSize: typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  topUpBox: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    backgroundColor: colors.brandLight,
  },
  topUpTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  choice: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: spacing.xs,
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  choiceOn: {
    borderColor: colors.brand,
    borderWidth: 2,
    backgroundColor: colors.brandLight,
  },
  choiceWarn: {
    borderColor: colors.danger,
    borderWidth: 2,
  },
  choiceText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  choiceMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  noStock: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.danger,
  },
  shortWarning: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.danger,
  },
  topUpNote: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  mediaBox: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  mediaTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  mediaButtons: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  mediaBtn: {
    flex: 1,
    minHeight: touch.minTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    backgroundColor: colors.brandLight,
  },
  mediaBtnDisabled: {
    opacity: 0.5,
  },
  mediaBtnText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.brand,
  },
  mediaMeta: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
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
  form: {
    padding: spacing.md,
    gap: spacing.md,
  },
  stepTitle: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  subTitle: {
    fontSize: typography.body,
    color: colors.textSecondary,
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
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
  },
  prepNotesBox: {
    borderLeftWidth: 3,
    borderLeftColor: colors.warning,
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    gap: 2,
  },
  prepNotesLabel: {
    fontSize: typography.caption,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  prepNotesText: {
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  warnText: {
    color: colors.warning,
    fontSize: typography.body,
    fontWeight: '600',
  },
  catchHint: {
    color: colors.warning,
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

export default PackingLineView;
