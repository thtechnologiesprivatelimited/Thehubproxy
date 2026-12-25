import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type {
  ConfirmDispatchResponse,
  DispatchShortfall,
  CreateDispatchResponse,
  DriverProfile,
  DriversResponse,
  SegregationResponse,
  SegregationStore,
} from '../../core/api/contracts';
import { useApiClient } from '../../core/api/useApiClient';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { ListPlaceholder } from '../../core/ui/ListPlaceholder';
import { FieldInput } from '../../core/ui/FieldInput';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { qtyOf } from '../../core/util/number';

type Step = 'driver' | 'form' | 'result';

/** Container counts the supervisor loads onto the van for one store. */
interface Load {
  crates: number;
  boxes: number;
}

/** Confirmed (dispatchable) lines and their total quantity for one store. */
function loadable(store: SegregationStore) {
  const lines = store.lines.filter((line) => line.status === 'confirmed');
  const qty = lines.reduce(
    (sum, line) => sum + (line.confirmedQty == null ? qtyOf(line.packedQty) : qtyOf(line.confirmedQty)),
    0,
  );
  // The total runs across every item in the store's load, so it only carries a
  // unit when they all share one. Mixing 5 pieces with 3 kg gives 8 of nothing,
  // and calling that 8 kg is how a van gets loaded on a wrong number.
  const bases = [...new Set(lines.map((line) => line.baseUom).filter(Boolean))];
  // Warehouse scales read to grams; anything past 3 dp is float noise.
  return {
    count: lines.length,
    qty: Number(qty.toFixed(3)),
    unit: bases.length === 1 ? (bases[0] as string) : null,
  };
}

/**
 * Supervisor "New trip". The whole send-off lives here so nobody has to open
 * the admin panel to turn segregated stores into a driver's trip: pick the
 * driver from the master (the backend refuses free-text names), enter the
 * vehicle, tick the segregation-complete stores and their crate/box counts.
 *
 * Only segregation-complete stores can be loaded (FR-DSP-04) — incomplete
 * ones stay visible but disabled, so the reason a store is missing is on
 * screen rather than a mystery. Saving leaves the trip in `draft`; the
 * result screen offers the send-off that moves the stock out.
 */
export function NewTripView({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  const api = useApiClient();
  const { date: fulfilmentDate } = useFulfilmentDate();

  const [step, setStep] = useState<Step>('driver');
  const [driver, setDriver] = useState<DriverProfile | null>(null);
  const [vehicle, setVehicle] = useState('');
  const [gate, setGate] = useState('');
  const [loads, setLoads] = useState<Record<string, Load>>({});

  // Add a driver from the field when a new one turns up and is not in the master
  // yet — minimal (name + phone), via the DSP-write quick-driver endpoint, so a
  // dispatcher with no full-driver rights can still record the trip.
  const [showNewDriver, setShowNewDriver] = useState(false);
  const [ndName, setNdName] = useState('');
  const [ndPhone, setNdPhone] = useState('');
  const [ndBusy, setNdBusy] = useState(false);

  const createDriverNow = async () => {
    const name = ndName.trim();
    if (!name || !ndPhone.trim()) {
      setError(t('required'));
      return;
    }
    setNdBusy(true);
    setError(null);
    try {
      const created = await api.request<{ userId: string; name: string; phone: string }>(
        '/api/v1/dispatches/quick-driver',
        { method: 'POST', body: { name, phone: ndPhone.trim() } },
      );
      setDriver({ userId: created.userId, name: created.name, phone: created.phone, licenseNumber: '', licenseExpiry: '' });
      setShowNewDriver(false);
      setNdName('');
      setNdPhone('');
      setStep('form');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setNdBusy(false);
    }
  };

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CreateDispatchResponse | null>(null);
  const [sentOff, setSentOff] = useState(false);
  const [shortfalls, setShortfalls] = useState<DispatchShortfall[]>([]);

  const driversQuery = useQuery({
    queryKey: ['drivers'],
    queryFn: () => api.request<DriversResponse>('/api/v1/drivers'),
    enabled: step === 'driver',
  });
  const storesQuery = useQuery({
    queryKey: ['segregation', fulfilmentDate],
    queryFn: () => api.request<SegregationResponse>(`/api/v1/segregation?date=${fulfilmentDate}`),
    enabled: step === 'form',
  });

  const stores = storesQuery.data?.stores ?? [];
  const selected = Object.keys(loads);

  const toggleStore = (storeId: string) =>
    setLoads((current) => {
      if (current[storeId]) {
        const { [storeId]: _dropped, ...rest } = current;
        return rest;
      }
      return { ...current, [storeId]: { crates: 0, boxes: 0 } };
    });

  const setLoad = (storeId: string, patch: Partial<Load>) =>
    setLoads((current) => ({ ...current, [storeId]: { ...current[storeId], ...patch } }));

  const onSave = async () => {
    if (!driver) return;
    // Deliberately a length floor, not a plate pattern: Indian formats vary by
    // state and vintage, and a regex that rejects a real van at the loading bay
    // is worse than a typo in the record. This only catches "55".
    if (vehicle.trim().length < 4) {
      setError(t('vehicleRequired'));
      return;
    }
    // Every gate scan on this trip is stamped with this gate (FR-DSP-06);
    // blank here and the scans cannot say where they happened.
    if (gate.trim() === '') {
      setError(t('gateRequired'));
      return;
    }
    if (selected.length === 0) {
      setError(t('selectAtLeastOneStore'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const created = await api.request<CreateDispatchResponse>('/api/v1/dispatches', {
        method: 'POST',
        body: {
          fulfilmentDate,
          driverUserId: driver.userId,
          vehicleNumber: vehicle.trim(),
          gate: gate.trim(),
          stores: selected.map((storeId) => ({
            storeId,
            crates: loads[storeId].crates,
            boxes: loads[storeId].boxes,
          })),
        },
      });
      setResult(created);
      setStep('result');
    } catch (e) {
      // 409s name the blocker (segregation incomplete, nothing left to
      // dispatch, day closed) — show them verbatim.
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  const onSendOff = async () => {
    if (!result) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.request<ConfirmDispatchResponse>(
        `/api/v1/dispatches/${result.id}/confirm`,
        { method: 'POST' },
      );
      setShortfalls(res.shortfalls ?? []);
      setSentOff(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setSubmitting(false);
    }
  };

  const header = (
    <View style={styles.stepHeader}>
      <Pressable
        accessibilityRole="button"
        onPress={() => (step === 'form' ? setStep('driver') : onClose())}
        style={styles.backButton}
        testID="trip-new-back"
      >
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      {driver ? <Text style={styles.driverBadge}>{driver.name}</Text> : null}
    </View>
  );

  if (step === 'result') {
    return (
      <View style={styles.centered}>
        <View style={styles.chipRow}>
          <StatusChip
            label={sentOff ? t('sentOff') : t('tripSaved')}
            tone="success"
            testID="trip-saved"
          />
        </View>
        <Text style={styles.resultMeta}>
          {result?.lines ?? 0} {t('linesLabel')} · {selected.length} {t('storesLabel')}
        </Text>
        {shortfalls.length > 0 ? (
          <View style={styles.shortBox} testID="trip-shortfalls">
            <Text style={styles.shortTitle}>{t('shippedShort')}</Text>
            {shortfalls.map((sf) => (
              <Text key={sf.itemId} style={styles.shortLine}>
                {sf.nameEn}: {t('short')} {sf.short} {sf.baseUom ?? t('kg')}
              </Text>
            ))}
          </View>
        ) : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <View style={styles.fullWidth}>
          {sentOff ? null : (
            <BigActionButton
              label={t('sendOff')}
              onPress={() => void onSendOff()}
              loading={submitting}
              testID="trip-send-off"
            />
          )}
          <View style={styles.doneSpacer}>
            <BigActionButton label={t('done')} onPress={onClose} testID="trip-done" />
          </View>
        </View>
      </View>
    );
  }

  if (step === 'driver') {
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.section}>
          <Text style={styles.stepTitle}>{t('selectDriver')}</Text>
          {!showNewDriver ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setShowNewDriver(true);
              }}
              style={styles.newDriverBtn}
              testID="new-driver-open"
            >
              <Text style={styles.newDriverText}>{t('newDriver')}</Text>
            </Pressable>
          ) : (
            <View style={styles.newDriverForm} testID="new-driver-form">
              <FieldInput label={t('driverName')} value={ndName} onChangeText={setNdName} testID="nd-name" />
              <FieldInput
                label={t('phone')}
                value={ndPhone}
                onChangeText={setNdPhone}
                keyboardType="phone-pad"
                testID="nd-phone"
              />
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              <BigActionButton
                label={ndBusy ? t('saving') : t('createDriver')}
                onPress={() => void createDriverNow()}
                loading={ndBusy}
                testID="nd-create"
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setShowNewDriver(false);
                  setError(null);
                }}
                style={styles.ndCancelBtn}
                testID="nd-cancel"
              >
                <Text style={styles.ndCancel}>{t('cancel')}</Text>
              </Pressable>
            </View>
          )}
        </View>
        <FlatList
          data={driversQuery.data?.drivers ?? []}
          keyExtractor={(d) => d.userId}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <ListPlaceholder query={driversQuery} empty={t('noDrivers')} />
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setDriver(item);
                setError(null);
                setStep('form');
              }}
              style={({ pressed }) => [styles.pickRow, pressed && styles.pickRowPressed]}
              testID={`trip-driver-${item.userId}`}
            >
              <Text style={styles.pickName}>{item.name}</Text>
              <Text style={styles.pickMeta}>{item.phone}</Text>
            </Pressable>
          )}
        />
      </View>
    );
  }

  // step === 'form'
  return (
    <View style={styles.container}>
      {header}
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <FieldInput
          label={t('vehicleNumber')}
          value={vehicle}
          // Plates are upper case on the RC; typing "mp20" and storing that
          // splits the same vehicle into two strings in the trip history.
          onChangeText={(text) => setVehicle(text.toUpperCase())}
          testID="trip-vehicle"
        />
        <FieldInput label={t('locationLabel')} value={gate} onChangeText={setGate} testID="trip-gate" />
        <Text style={styles.stepTitle}>{t('storesToLoad')}</Text>
        {storesQuery.isPending ? <Text style={styles.emptyText}>{t('loading')}</Text> : null}
        {!storesQuery.isPending && stores.length === 0 ? (
          <Text style={styles.emptyText}>{t('noStoresReady')}</Text>
        ) : null}
        {stores.map((store) => {
          const { count, qty, unit } = loadable(store);
          const load = loads[store.storeId];
          const disabled = !store.complete;
          return (
            <View key={store.storeId} style={styles.storeCard} testID={`trip-store-${store.storeCode}`}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: !!load, disabled }}
                disabled={disabled}
                onPress={() => toggleStore(store.storeId)}
                style={({ pressed }) => [
                  styles.storeRow,
                  !!load && styles.storeRowOn,
                  disabled && styles.storeRowOff,
                  pressed && !disabled && styles.pickRowPressed,
                ]}
                testID={`trip-store-toggle-${store.storeCode}`}
              >
                <Text style={[styles.tick, !!load && styles.tickOn]}>{load ? '✓' : ''}</Text>
                <View style={styles.storeMain}>
                  <Text style={styles.pickName}>{store.storeCode}</Text>
                  <Text style={styles.pickMeta}>
                    {count} {t('linesLabel')} · {qty} {unit ?? t('units')}
                  </Text>
                </View>
                {disabled ? (
                  <StatusChip label={t('segregationPending')} tone="warning" />
                ) : (
                  <StatusChip label={t('storeComplete')} tone="success" />
                )}
              </Pressable>
              {load ? (
                <View style={styles.loadRow}>
                  <Stepper
                    label={t('cratesLabel')}
                    value={load.crates}
                    onChange={(crates) => setLoad(store.storeId, { crates })}
                    testID={`trip-crates-${store.storeCode}`}
                  />
                  <Stepper
                    label={t('boxesLabel')}
                    value={load.boxes}
                    onChange={(boxes) => setLoad(store.storeId, { boxes })}
                    testID={`trip-boxes-${store.storeCode}`}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      <View style={styles.footer}>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <BigActionButton
          label={t('saveTrip')}
          onPress={() => void onSave()}
          disabled={selected.length === 0}
          loading={submitting}
          testID="trip-save"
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
  driverBadge: {
    flexShrink: 1,
    fontSize: typography.body,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  section: {
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  newDriverBtn: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  newDriverText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.brand,
  },
  newDriverForm: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    backgroundColor: colors.brandLight,
    gap: spacing.sm,
  },
  ndCancelBtn: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ndCancel: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textSecondary,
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
  storeCard: {
    gap: spacing.sm,
  },
  storeRow: {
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
  storeRowOn: {
    borderColor: colors.brand,
    borderWidth: 2,
    backgroundColor: colors.brandLight,
  },
  storeRowOff: {
    opacity: 0.55,
  },
  tick: {
    width: spacing.lg,
    fontSize: typography.title,
    fontWeight: '700',
    color: colors.brand,
  },
  tickOn: {
    color: colors.brand,
  },
  storeMain: {
    flex: 1,
    gap: spacing.xs,
  },
  loadRow: {
    gap: spacing.sm,
    paddingLeft: spacing.lg,
  },
  emptyText: {
    fontSize: typography.body,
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
  chipRow: {
    alignItems: 'center',
  },
  shortBox: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: '#B8860B',
    backgroundColor: '#FFF7E6',
    width: '100%',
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
  resultMeta: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
  },
  fullWidth: {
    width: '100%',
  },
  doneSpacer: {
    marginTop: spacing.sm,
  },
});

export default NewTripView;
