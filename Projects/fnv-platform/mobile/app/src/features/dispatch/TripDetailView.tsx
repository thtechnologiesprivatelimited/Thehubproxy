import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError } from '../../core/api/client';
import type {
  ConfirmDispatchResponse,
  DispatchShortfall,
  CrateAssetType,
  CreateStoreReturnResponse,
  Dispatch,
  TripContainer,
  TripLine,
  TripResponse,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { appOutbox } from '../../core/outbox/appOutbox';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { bilingualName } from '../../core/i18n/itemName';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import DamageReturnView from './DamageReturnView';
import ReceivingView from './ReceivingView';
import { submitGateScan, validateBarcode } from './scanSubmit';
import { loadTripDetail, saveTripDetail } from './tripCache';
import { dispatchLines, groupTripLines, type StoreGroup } from './tripLines';

type Mode =
  | { kind: 'detail' }
  | { kind: 'receiving'; group: StoreGroup }
  | { kind: 'damage'; group: StoreGroup };

/**
 * Trip detail: lines grouped per destination store. Once the dispatch is
 * confirmed each store gets "Record receiving"; after the receiving is
 * recorded the store's later-return ("Report damage") flow opens up. Every
 * store also gets the quick crate-return form.
 */
/** hh:mm in the device's zone. A trip time is only ever read as a clock time. */
function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function TripDetailView({
  dispatch,
  canDispatch = false,
  onClose,
}: {
  dispatch: Dispatch;
  /** DSP write/full — supervisors send the vehicle off; drivers only receive. */
  canDispatch?: boolean;
  onClose: () => void;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();

  const query = useQuery({
    queryKey: ['dispatch-trip', dispatch.id],
    queryFn: async () => {
      const trip = await api.request<TripResponse>(`/api/v1/dispatches/${dispatch.id}/trip`);
      // Write through so the trip survives an app restart on the route.
      void saveTripDetail(dispatch.id, trip);
      return trip;
    },
  });

  // Offline (FR-DSP-08): the list row carries lines only against the mock —
  // the live list endpoint sends a count — so the cached detail written by the
  // last successful load is what actually keeps the trip browsable.
  const offline = query.isError && !(query.error instanceof ApiError);
  const [cached, setCached] = useState<TripResponse | null>(null);
  useEffect(() => {
    if (!query.isError) return;
    let cancelled = false;
    void loadTripDetail(dispatch.id).then((trip) => {
      if (!cancelled) setCached(trip);
    });
    return () => {
      cancelled = true;
    };
  }, [query.isError, dispatch.id]);

  const trip = query.data ?? cached;
  const lines = trip?.lines ?? (query.isError ? dispatchLines(dispatch) : []);
  const status = trip?.status ?? dispatch.status;
  const confirmed = status === 'confirmed';
  const groups = groupTripLines(lines);

  // Container counts per store — what the driver has to bring back.
  const containersByStore = new Map<string, TripContainer[]>();
  for (const c of trip?.containers ?? []) {
    const key = c.storeId ?? c.storeCode;
    const list = containersByStore.get(key) ?? [];
    list.push(c);
    containersByStore.set(key, list);
    if (key !== c.storeCode) containersByStore.set(c.storeCode, list);
  }

  // A freshly created trip is a draft: nothing has left the warehouse yet and
  // no store can receive. Confirming is the send-off — it moves the stock out
  // on the ledger — so it belongs with the supervisor loading the van, not in
  // the admin panel.
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [shortfalls, setShortfalls] = useState<DispatchShortfall[]>([]);
  const sendOff = async () => {
    setSendError(null);
    setShortfalls([]);
    setSending(true);
    try {
      const res = await api.request<ConfirmDispatchResponse>(
        `/api/v1/dispatches/${dispatch.id}/confirm`,
        { method: 'POST' },
      );
      // The van still goes; a short item is reported, not a blocker. Surface
      // what shipped short so the supervisor knows before it leaves the gate.
      setShortfalls(res.shortfalls ?? []);
      await query.refetch();
    } catch (e) {
      setSendError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSending(false);
    }
  };

  // Request #10: the driver marks when the wheels left and when they got back.
  // Not derived from the confirmation — a trip signed off at 05:00 and actually
  // driven at 06:30 would otherwise read as a 90-minute-longer run than it was.
  // Recorded on tap rather than typed: a driver at the gate is not going to
  // enter a time, and a time entered later is a guess.
  const departedAt = trip?.departedAt ?? null;
  const returnedAt = trip?.returnedAt ?? null;
  const [tripTimeBusy, setTripTimeBusy] = useState(false);
  const [tripTimeError, setTripTimeError] = useState<string | null>(null);
  const markTripTime = async (which: 'depart' | 'return') => {
    setTripTimeError(null);
    setTripTimeBusy(true);
    try {
      await api.request(`/api/v1/dispatches/${dispatch.id}/${which}`, { method: 'POST' });
      await query.refetch();
    } catch (e) {
      setTripTimeError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setTripTimeBusy(false);
    }
  };

  // Stores whose receiving was recorded in this session — covers the
  // queued-offline case and backends that do not echo line.received.
  const [receivedStores, setReceivedStores] = useState<ReadonlySet<string>>(new Set());
  const [mode, setMode] = useState<Mode>({ kind: 'detail' });

  const storeReceived = (group: StoreGroup) =>
    group.lines.every((line) => line.received) || receivedStores.has(group.storeKey);

  if (mode.kind === 'receiving') {
    const { group } = mode;
    return (
      <ReceivingView
        dispatchId={dispatch.id}
        group={group}
        onClose={(recorded) => {
          if (recorded) {
            setReceivedStores((current) => new Set(current).add(group.storeKey));
            void query.refetch();
          }
          setMode({ kind: 'detail' });
        }}
      />
    );
  }
  if (mode.kind === 'damage') {
    return (
      <DamageReturnView
        dispatchId={dispatch.id}
        group={mode.group}
        onClose={() => setMode({ kind: 'detail' })}
      />
    );
  }

  const lineTitle = (line: TripLine) =>
    bilingualName(line, lang);

  const renderGroup = ({ item: group }: { item: StoreGroup }) => {
    const received = storeReceived(group);
    return (
      <View style={styles.storeCard} testID={`trip-store-${group.storeKey}`}>
        <View style={styles.storeHeader}>
          <Text style={styles.storeName}>{group.storeCode}</Text>
          {received ? <StatusChip label={t('receivedLabel')} tone="success" /> : null}
        </View>
        {group.lines.map((line) => (
          <View key={line.id} style={styles.lineWrap} testID={`trip-line-${line.id}`}>
            <View style={styles.lineRow}>
              <View style={styles.lineMain}>
                <Text style={styles.lineName}>{lineTitle(line)}</Text>
                <View style={styles.lineChips}>
                  <StatusChip label={`${t('grade')} ${line.grade}`} tone="info" />
                </View>
              </View>
              <Text style={styles.lineQty}>
                {line.qty} {line.baseUom ?? t('kg')}
              </Text>
            </View>
            {status !== 'corrected' ? (
              <LineScanControl lineId={line.id} initialCount={line.scans?.length ?? 0} />
            ) : null}
          </View>
        ))}
        {(containersByStore.get(group.storeKey) ?? []).length > 0 ? (
          <View style={styles.containerRow} testID={`trip-containers-${group.storeKey}`}>
            <Text style={styles.containerLabel}>{t('containersLoaded')}</Text>
            <View style={styles.containerChips}>
              {(containersByStore.get(group.storeKey) ?? []).map((c) => (
                <StatusChip
                  key={c.assetType}
                  label={`${t(c.assetType === 'crate' ? 'assetCrate' : 'assetInsulatedBox')} \u00d7 ${c.count}`}
                  tone="info"
                />
              ))}
            </View>
          </View>
        ) : null}
        {confirmed && !received ? (
          <ActionButton
            label={t('recordReceiving')}
            onPress={() => setMode({ kind: 'receiving', group })}
            testID={`record-receiving-${group.storeKey}`}
          />
        ) : null}
        {received ? (
          <ActionButton
            label={t('reportDamage')}
            subtle
            onPress={() => setMode({ kind: 'damage', group })}
            testID={`report-damage-${group.storeKey}`}
          />
        ) : null}
        <CrateReturnForm group={group} />
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.stepHeader}>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.backButton} testID="trip-back">
          <Text style={styles.backText}>‹ {t('back')}</Text>
        </Pressable>
        {offline ? <StatusChip label={t('offlineCopy')} tone="warning" /> : null}
      </View>
      <Text style={styles.title}>{dispatch.vehicleNumber}</Text>
      <FlatList
        data={groups}
        keyExtractor={(group) => group.storeKey}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.brand}
          />
        }
        ListEmptyComponent={
          <Text style={styles.emptyText}>{query.isPending ? t('loading') : '—'}</Text>
        }
        renderItem={renderGroup}
      />
      {confirmed ? (
        <View style={styles.tripTimeBar}>
          <Text style={styles.tripTimeText}>
            {departedAt ? `${t('left')} ${formatClock(departedAt)}` : t('notDepartedYet')}
            {returnedAt
              ? ` · ${t('tripBackAt')} ${formatClock(returnedAt)}`
              : departedAt
                ? ` · ${t('stillOut')}`
                : ''}
          </Text>
          {tripTimeError ? <Text style={styles.sendError}>{tripTimeError}</Text> : null}
          {!departedAt ? (
            <ActionButton
              label={t('markDeparted')}
              onPress={() => void markTripTime('depart')}
              testID="trip-mark-departed"
            />
          ) : !returnedAt ? (
            <ActionButton
              label={t('markReturned')}
              subtle
              onPress={() => void markTripTime('return')}
              testID="trip-mark-returned"
            />
          ) : null}
        </View>
      ) : null}
      {canDispatch && status === 'draft' ? (
        <View style={styles.sendFooter}>
          {shortfalls.length > 0 ? (
            <View style={styles.shortBox} testID="dispatch-shortfalls">
              <Text style={styles.shortTitle}>{t('shippedShort')}</Text>
              {shortfalls.map((sf) => (
                <Text key={sf.itemId} style={styles.shortLine}>
                  {sf.nameEn}: {t('short')} {sf.short} {sf.baseUom ?? t('kg')} ({t('sent')} {sf.shipped}/{sf.ordered})
                </Text>
              ))}
            </View>
          ) : null}
          {sendError ? <Text style={styles.sendError}>{sendError}</Text> : null}
          <BigActionButton
            label={t('sendOff')}
            onPress={() => void sendOff()}
            loading={sending}
            testID="trip-send-off"
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Crate return, right on the store card: asset type, count stepper, save.
 * Collapsed behind a dashed toggle so multi-store trips stay scannable.
 */
function CrateReturnForm({ group }: { group: StoreGroup }) {
  const { t } = useLanguage();
  const api = useApiClient();

  const [open, setOpen] = useState(false);
  const [asset, setAsset] = useState<CrateAssetType>('crate');
  const [count, setCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const onSave = async () => {
    setError(null);
    setSaved(false);
    setSubmitting(true);
    try {
      await api.request<CreateStoreReturnResponse>('/api/v1/crates/store-returns', {
        method: 'POST',
        // Trip lines may lack storeId until the backend adds it (see
        // TripLine.storeId); the storeCode is the pragmatic fallback.
        body: { storeId: group.storeId ?? group.storeCode, assetType: asset, count },
      });
      setSaved(true);
      setCount(1);
    } catch (e) {
      // The 409 names the outstanding balance — verbatim.
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.crateToggle, pressed && styles.cratePressed]}
        testID={`crate-return-open-${group.storeKey}`}
      >
        <Text style={styles.crateToggleText}>{t('crateReturn')}</Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.crateForm} testID={`crate-return-${group.storeKey}`}>
      <Text style={styles.fieldLabel}>{t('crateReturn')}</Text>
      <Segmented<CrateAssetType>
        options={[
          { value: 'crate', label: t('assetCrate') },
          { value: 'insulated_box', label: t('assetInsulatedBox') },
        ]}
        value={asset}
        onChange={(next) => {
          setAsset(next);
          setSaved(false);
          setError(null);
        }}
        testID={`crate-asset-${group.storeKey}`}
      />
      <Stepper
        label={t('countLabel')}
        value={count}
        onChange={setCount}
        min={1}
        testID={`crate-count-${group.storeKey}`}
      />
      {saved ? (
        <StatusChip label={t('crateReturnSaved')} tone="success" testID={`crate-saved-${group.storeKey}`} />
      ) : null}
      {error ? (
        <Text style={styles.errorText} testID={`crate-error-${group.storeKey}`}>
          {error}
        </Text>
      ) : null}
      <ActionButton
        label={submitting ? '…' : t('saveCrateReturn')}
        onPress={() => {
          if (!submitting) void onSave();
        }}
        testID={`crate-save-${group.storeKey}`}
      />
    </View>
  );
}

/**
 * Per-line gate scan (FR-DSP-06): the driver keys the crate barcode as the van
 * is loaded, and each scan is posted against this dispatch line. There is no
 * camera scanner dependency, so entry is manual — the running count reassures
 * the driver every crate was accounted for.
 */
function LineScanControl({ lineId, initialCount }: { lineId: string; initialCount: number }) {
  const { t } = useLanguage();
  const api = useApiClient();
  const [open, setOpen] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [count, setCount] = useState(initialCount);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The box may be the wrong one. Not an error — the scan is recorded and the
  // trip is not blocked — but the person holding it is the only one who can
  // still go and look.
  const [mismatch, setMismatch] = useState<string | null>(null);

  const onAdd = async () => {
    if (!validateBarcode(barcode)) {
      setError(t('barcodeRequired'));
      return;
    }
    setError(null);
    setMismatch(null);
    setSubmitting(true);
    const res = await submitGateScan(api, appOutbox, lineId, barcode);
    setSubmitting(false);
    if (res.status === 'created') {
      setCount(res.scanCount);
      setBarcode('');
      // Only on an explicit false. `undefined`/`null` means the server had
      // nothing to compare against, and warning then would train the
      // gatekeeper to dismiss the warning that matters.
      if (res.matched === false) {
        setMismatch(res.expected ? `${t('barcodeMismatch')} ${res.expected}` : t('barcodeMismatch'));
      }
    } else if (res.status === 'queued') {
      // Offline — count it optimistically; the scan syncs on reconnect.
      setCount((c) => c + 1);
      setBarcode('');
    } else {
      setError(res.message);
    }
  };

  return (
    <View style={styles.scanRow} testID={`scan-${lineId}`}>
      <View style={styles.scanHeader}>
        <Text style={styles.scanCount} testID={`scan-count-${lineId}`}>
          {t('scanned')}: {count}
        </Text>
        {!open ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpen(true)}
            style={({ pressed }) => [styles.scanToggle, pressed && styles.cratePressed]}
            testID={`scan-open-${lineId}`}
          >
            <Text style={styles.crateToggleText}>{t('gateScan')}</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View style={styles.scanInputRow}>
          <TextInput
            style={styles.scanInput}
            value={barcode}
            onChangeText={setBarcode}
            placeholder={t('scanBarcode')}
            placeholderTextColor={colors.textSecondary}
            autoCapitalize="characters"
            autoCorrect={false}
            onSubmitEditing={() => {
              if (!submitting) void onAdd();
            }}
            testID={`scan-input-${lineId}`}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              if (!submitting) void onAdd();
            }}
            style={({ pressed }) => [styles.scanAdd, pressed && styles.actionButtonPressed]}
            testID={`scan-add-${lineId}`}
          >
            <Text style={styles.actionButtonText}>{submitting ? '…' : t('addScan')}</Text>
          </Pressable>
        </View>
      ) : null}
      {error ? (
        <Text style={styles.errorText} testID={`scan-error-${lineId}`}>
          {error}
        </Text>
      ) : null}
      {mismatch ? (
        <Text style={styles.scanMismatch} testID={`scan-mismatch-${lineId}`}>
          ⚠ {mismatch}
        </Text>
      ) : null}
    </View>
  );
}

/** Full-width in-card action; `subtle` renders the bordered secondary look. */
function ActionButton({
  label,
  onPress,
  subtle,
  testID,
}: {
  label: string;
  onPress: () => void;
  subtle?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        subtle && styles.actionButtonSubtle,
        pressed && styles.actionButtonPressed,
      ]}
      testID={testID}
    >
      <Text style={[styles.actionButtonText, subtle && styles.actionButtonTextSubtle]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sendFooter: {
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  shortBox: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warning ?? '#B8860B',
    backgroundColor: '#FFF7E6',
  },
  shortTitle: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  shortLine: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  tripTimeBar: {
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tripTimeText: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  sendError: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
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
  title: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    flexGrow: 1,
  },
  storeCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  containerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  containerLabel: {
    fontSize: typography.caption,
    color: colors.textSecondary,
  },
  containerChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  storeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  storeName: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: touch.minTarget * 1.25,
  },
  lineMain: {
    flex: 1,
    gap: spacing.xs,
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
  lineQty: {
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lineWrap: {
    gap: spacing.xs,
  },
  scanRow: {
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  scanHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  scanCount: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  scanToggle: {
    minHeight: touch.minTarget,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanInputRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
  },
  scanInput: {
    flex: 1,
    minHeight: touch.minTarget,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontSize: typography.bodyLarge,
    color: colors.textPrimary,
    backgroundColor: colors.surface,
  },
  scanAdd: {
    minHeight: touch.minTarget,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButton: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  actionButtonSubtle: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.brand,
  },
  actionButtonPressed: {
    opacity: 0.85,
  },
  actionButtonText: {
    color: colors.textOnBrand,
    fontSize: typography.bodyLarge,
    fontWeight: '700',
  },
  actionButtonTextSubtle: {
    color: colors.brand,
  },
  crateToggle: {
    minHeight: touch.minTarget,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cratePressed: {
    backgroundColor: colors.brandLight,
  },
  crateToggleText: {
    color: colors.brand,
    fontSize: typography.body,
    fontWeight: '700',
  },
  crateForm: {
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  fieldLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
  },
  // Amber, not red: the scan was accepted and the van can go. This is
  // "look at that box", not "you did something wrong".
  scanMismatch: {
    color: colors.warning,
    fontSize: typography.body,
    fontWeight: '600',
  },
  emptyText: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
});

export default TripDetailView;
