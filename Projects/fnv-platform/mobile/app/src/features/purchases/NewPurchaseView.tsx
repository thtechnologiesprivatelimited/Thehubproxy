import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import type {
  Item,
  ItemsResponse,
  ItemVendorsResponse,
  ProgressResponse,
  ProgressRow,
  PurchaseDeviation,
  TopItemsResponse,
  Vendor,
  VendorsResponse,
  VendorWasteResponse,
} from '../../core/api/contracts';
import { availableUnits, factorFor } from './buyUnits';
import { rateFromTotal, totalFromRate, totalIsRounded } from './lineMoney';
import { useApiClient } from '../../core/api/useApiClient';
import { useLanguage } from '../../core/i18n/LanguageProvider';
import { appOutbox } from '../../core/outbox/appOutbox';
import { BigActionButton } from '../../core/ui/BigActionButton';
import { FieldInput } from '../../core/ui/FieldInput';
import { Segmented } from '../../core/ui/Segmented';
import { StatusChip } from '../../core/ui/StatusChip';
import { Stepper } from '../../core/ui/Stepper';
import { colors, radius, spacing, touch, typography } from '../../core/ui/tokens';
import { shiftedISO } from '../../core/util/date';
import { useFulfilmentDate } from '../../core/date/FulfilmentDateProvider';
import { formatINR, parsePositive, qtyOf, round3 } from '../../core/util/number';
import {
  buildPurchasePayload,
  lineAmount,
  linesTotal,
  markConfirmedLines,
  PaymentValidationError,
  submitPurchase,
  type PaymentChoice,
  type PaymentMode,
  type PurchaseLineDraft,
  type PurchasePayload,
  type SubmitPurchaseResult,
} from './purchaseSubmit';

type Step = 'vendor' | 'lines' | 'pickItem' | 'editLine' | 'payment' | 'deviations' | 'result';

interface DraftLine extends PurchaseLineDraft {
  nameEn: string;
  nameHi: string;
  /** Kept per line so the basket shows "2 pack", not a blanket "kg". */
  baseUom: string;
}

type PayKind = 'full' | 'partial' | 'credit';

type Result = { kind: 'saved'; total: number } | { kind: 'queued' };

/** Waste-badge colour: red ≥8%, amber ≥4%, else green. */
function wasteColor(pct: number): string {
  return pct >= 8 ? '#A32D2D' : pct >= 4 ? '#854F0B' : '#3B6D11';
}

/** Fill-badge colour: red under 60% of demand met, amber under 90%. */
function fillColor(pct: number): string {
  return pct < 60 ? '#A32D2D' : pct < 90 ? '#854F0B' : '#3B6D11';
}

/**
 * How far back the shortfall hint looks. Long enough to average out a bad
 * day, short enough that a habit the buyer has already fixed stops nagging.
 */
const FILL_WINDOW_DAYS = 30;

/**
 * Only an item that actually ran short is worth interrupting the buy for. A
 * badge on every item would be wallpaper, and the ones at 100% are precisely
 * the ones needing no attention.
 */
const FILL_ALERT_BELOW = 90;

/**
 * Vendor → line builder → payment, submitted as ONE POST /purchases.
 *
 * `startWithItem` enters from the buying list: the item is already decided, so
 * the flow opens straight on that item's quantity screen and skips the item
 * search entirely. Picking an item out of the full catalogue when the list you
 * just tapped already named it was the slowest step of a mandi trip.
 *
 * The vendor is a FIELD on the form, not a preceding screen — a buyer standing
 * at a stall records what is in front of them and names the trader after.
 */
export function NewPurchaseView({
  onClose,
  startWithItem = null,
}: {
  onClose: () => void;
  startWithItem?: ProgressRow | null;
}) {
  const { t, lang } = useLanguage();
  const api = useApiClient();
  const { date: fulfilmentDate } = useFulfilmentDate();

  // Starts on the purchase form. The vendor used to be a mandatory first
  // screen, which meant a buyer standing at a stall had to name the trader
  // before they could record what was in front of them. It is a field on the
  // form now — still required to save, just no longer a gate to start.
  const [step, setStep] = useState<Step>('lines');
  // Cleared once consumed, so going "back" from the quantity screen lands on
  // the normal item search rather than bouncing into the same item forever.
  const [pendingItem, setPendingItem] = useState<ProgressRow | null>(startWithItem);
  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [vendorQuery, setVendorQuery] = useState('');
  // Which screen asked for the vendor. Entering from the buying list lands
  // straight in the line editor and never passes the form, so the vendor has
  // to be reachable — and returnable — from there too.
  const [vendorReturnTo, setVendorReturnTo] = useState<Step>('lines');
  // Where Back goes from the quantity screen. Arriving from the buying list
  // never passes the item picker, so sending Back there dropped the buyer on a
  // search screen they had not opened and could not explain.
  const [editLineReturnTo, setEditLineReturnTo] = useState<Step>('pickItem');
  const [lines, setLines] = useState<DraftLine[]>([]);

  // Line editor state.
  const [itemQuery, setItemQuery] = useState('');
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  // The unit this line is being bought in. Seeded from the buying list line the
  // buyer tapped, so the default answer is the one the list asked for.
  const [buyUom, setBuyUom] = useState('');
  const unitChoices = useMemo(
    () => (editingItem ? availableUnits(editingItem, startWithItem?.baseUom) : []),
    [editingItem, startWithItem],
  );
  const buyFactor = editingItem && buyUom ? factorFor(editingItem, buyUom) : null;
  const [qtyText, setQtyText] = useState('');
  const [rateText, setRateText] = useState('');
  // What the buyer actually paid for the whole line. At the mandi the number
  // that gets agreed out loud is the TOTAL — "that lot, six hundred rupees" —
  // and the per-unit rate is the thing nobody works out. Entering either one
  // fills in the other, so whichever the trader said can be typed straight in.
  const [totalText, setTotalText] = useState('');
  const [provisional, setProvisional] = useState(false);
  const [crates, setCrates] = useState(0);
  // Request #3: produce bought by the crate is COUNTED in crates at the mandi.
  // Only offered for an item that has a crate weight — without one the server
  // cannot convert, and offering the choice would only produce a rejection.

  // Payment step state.
  const [payKind, setPayKind] = useState<PayKind | null>(null);
  const [payMode, setPayMode] = useState<PaymentMode>('cash');
  const [amountText, setAmountText] = useState('');
  const [reference, setReference] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deviations, setDeviations] = useState<PurchaseDeviation[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const pendingPayloadRef = useRef<PurchasePayload | null>(null);

  // Request #4: when the buyer arrived from the buying list, the item is
  // already decided — so offer that item's suppliers instead of the whole book,
  // which is where wrong-vendor entries come from. A free-form buy (no item
  // yet) still lists everyone, and so does an item nobody has been recorded
  // supplying: the server falls back to the full list rather than handing back
  // an empty dropdown, which would stop the mandi run dead.
  const [showAllVendors, setShowAllVendors] = useState(false);
  const vendorFilterItemId = showAllVendors ? null : (startWithItem?.itemId ?? null);

  // Add a vendor from the mandi when a new supplier is not yet in the book and
  // the buyer cannot reach the admin. Minimal — name + phone + mandi/farm — and
  // posted to the buy-scoped endpoint (PUR write), so a buyer who has no VND
  // write can still record the purchase against a real supplier.
  const [showNewVendor, setShowNewVendor] = useState(false);
  const [nvName, setNvName] = useState('');
  const [nvPhone, setNvPhone] = useState('');
  const [nvType, setNvType] = useState<'mandi' | 'farm'>('mandi');
  const [nvBusy, setNvBusy] = useState(false);

  const createVendorNow = async () => {
    const name = nvName.trim();
    if (!name) {
      setError(t('required'));
      return;
    }
    setNvBusy(true);
    setError(null);
    try {
      const res = await api.send<Vendor & { error?: string }>('/api/v1/purchases/quick-vendor', {
        method: 'POST',
        body: { name, phone: nvPhone.trim(), type: nvType },
      });
      if (!res.ok) {
        // A duplicate (same name + phone) or a validation error comes back with
        // a message — show it verbatim rather than a generic failure.
        setError(res.data?.error ?? t('somethingWentWrong'));
        return;
      }
      const created = res.data as Vendor;
      // Select the new vendor straight into the purchase and return to whichever
      // screen asked for it, exactly as tapping an existing vendor row does.
      setVendor({ id: created.id, name: created.name, type: created.type, phone: created.phone, balance: 0 });
      setShowNewVendor(false);
      setNvName('');
      setNvPhone('');
      setNvType('mandi');
      setStep(vendorReturnTo);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('somethingWentWrong'));
    } finally {
      setNvBusy(false);
    }
  };

  // Which vendors are ACTUALLY assigned to this item. Asked separately from the
  // filtered list because the two answer different questions: the filtered list
  // falls back to the whole book when nothing is assigned, so a filtered list
  // and an unfiltered one can be identical. Without this the screen cannot tell
  // the buyer whether it is showing this item's suppliers or simply everyone.
  const assignedQuery = useQuery({
    queryKey: ['item-vendors', startWithItem?.itemId],
    queryFn: () =>
      api.request<ItemVendorsResponse>(`/api/v1/items/${startWithItem?.itemId}/vendors`),
    enabled: step === 'vendor' && !!startWithItem?.itemId,
  });
  const noSuppliersAssigned = assignedQuery.data?.allVendorsOffered === true;

  // The vendor-first flow picks the vendor before any item exists, so its list
  // cannot be filtered at all. The wrong-vendor entry the filter exists to stop
  // is still possible there — so the pairing is checked at the line instead,
  // where both halves are finally known. A warning, not a block: the buyer is
  // standing in the mandi and the assignment list may simply be out of date.
  const lineItemVendors = useQuery({
    queryKey: ['item-vendors', editingItem?.id],
    queryFn: () => api.request<ItemVendorsResponse>(`/api/v1/items/${editingItem?.id}/vendors`),
    enabled: step === 'editLine' && !!editingItem?.id,
  });
  const vendorNotListed =
    !!vendor &&
    lineItemVendors.data?.allVendorsOffered === false &&
    !(lineItemVendors.data?.vendors ?? []).some((v) => v.vendorId === vendor.id);
  const vendorsQuery = useQuery({
    queryKey: ['vendors', vendorFilterItemId],
    queryFn: () =>
      api.request<VendorsResponse>(
        vendorFilterItemId
          ? `/api/v1/vendors?itemId=${encodeURIComponent(vendorFilterItemId)}`
          : '/api/v1/vendors',
      ),
    enabled: step === 'vendor',
  });
  // Improvement #3, the other direction. The vendor-first flow picks the vendor
  // before any item exists, so the vendor list cannot be filtered — instead the
  // ITEM list is narrowed to what this vendor is assigned to supply. Between the
  // two directions a vendor and an item can never be paired unless somebody in
  // the admin said they go together.
  const itemsQuery = useQuery({
    queryKey: ['items', itemQuery, vendor?.id],
    queryFn: () =>
      api.request<ItemsResponse>(
        `/api/v1/items?q=${encodeURIComponent(itemQuery)}` +
          // Narrow to the vendor's assigned items ONLY for the default (unsearched)
          // list — that is the curated "what this vendor supplies" view. The moment
          // the buyer types a query they are doing an off-list buy ("type to search
          // all items"), so the vendor filter is dropped and the whole catalogue is
          // searchable. Buying an item the vendor is not assigned to is allowed on
          // purpose — the line editor still flags it (vendorNotListed), a warning,
          // not a block. Without this, suppliedBy hid every unassigned item and the
          // off-list buy could not be reached at all.
          (vendor && itemQuery.trim() === '' ? `&suppliedBy=${encodeURIComponent(vendor.id)}` : ''),
      ),
    // Also when arriving from the buying list: the effect below needs the
    // REAL item, because a hand-built stand-in has no uomConversions and the
    // unit chips would silently offer nothing to choose.
    enabled: step === 'pickItem' || pendingItem !== null,
  });

  // Vendor grading-waste, to nudge the buy: each vendor's reject rate and a
  // suggested buffer, shown where the vendor is chosen and kept in the header
  // through the line builder. Supervisors have ANL read, so this is allowed.
  const vendorWasteQuery = useQuery({
    queryKey: ['vendor-waste'],
    queryFn: () => api.request<VendorWasteResponse>('/api/v1/analytics/vendor-waste'),
    enabled: step === 'vendor' || step === 'lines',
  });
  const wasteByVendor = useMemo(() => {
    const m = new Map<string, { pct: number; buffer: number }>();
    for (const v of vendorWasteQuery.data?.vendors ?? []) {
      const pct = Number(v.wastePct);
      // Buffer to still net the demand after w% is rejected: w / (1 − w).
      const buffer = pct > 0 && pct < 100 ? Math.ceil((pct * 100) / (100 - pct)) : 0;
      m.set(v.vendorId, { pct, buffer });
    }
    return m;
  }, [vendorWasteQuery.data]);

  // Recent shortfall, to nudge the quantity: how much of each item's demand
  // actually went out over the last month. Vendor waste says "buy extra from
  // this vendor"; this says "buy more of this item". The window ends
  // yesterday — today's own indent is not history.
  const fillRange = useMemo(
    () => ({ from: shiftedISO(-FILL_WINDOW_DAYS), to: shiftedISO(-1) }),
    [],
  );
  const topItemsQuery = useQuery({
    queryKey: ['top-items', fillRange.from, fillRange.to],
    queryFn: () =>
      api.request<TopItemsResponse>(
        `/api/v1/analytics/top-items?from=${fillRange.from}&to=${fillRange.to}&limit=500`,
      ),
    enabled: step === 'pickItem' || step === 'editLine',
  });
  const fillByItem = useMemo(() => {
    const m = new Map<string, { pct: number; short: number }>();
    for (const r of topItemsQuery.data?.rows ?? []) {
      if (r.fillPct === null) continue;
      const pct = Number(r.fillPct);
      if (!Number.isFinite(pct) || pct >= FILL_ALERT_BELOW) continue;
      m.set(r.itemId, { pct, short: Math.max(Number(r.demandedQty) - Number(r.soldQty), 0) });
    }
    return m;
  }, [topItemsQuery.data]);

  // What the day's buying list still wants, per item. Without this the buyer
  // picks an item and types a number with no target in front of them — the
  // figure lives on the previous screen, so it has to be carried in the head
  // across a vendor pick and a search. Deliberately NOT pre-filled into the
  // quantity box: that field means "what I actually bought", and defaulting it
  // to the target is how a short delivery quietly gets recorded as a full one.
  const progressQuery = useQuery({
    queryKey: ['purchase-progress', fulfilmentDate],
    queryFn: () =>
      api.request<ProgressResponse>(`/api/v1/purchases/progress?date=${fulfilmentDate}`),
    enabled: step === 'pickItem' || step === 'editLine',
  });
  const needByItem = useMemo(() => {
    const m = new Map<string, ProgressRow>();
    for (const r of progressQuery.data?.progress ?? []) m.set(r.itemId, r);
    return m;
  }, [progressQuery.data]);

  // Quantities already staged in this basket but not yet submitted still count
  // against the target, or a buyer adding a second line for the same item sees
  // the original shortfall again and buys it twice.
  const draftQtyByItem = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.qty);
    return m;
  }, [lines]);

  const stillNeeded = (itemId: string): { row: ProgressRow; left: number } | null => {
    const row = needByItem.get(itemId);
    if (!row) return null;
    return { row, left: Math.max(qtyOf(row.remaining) - (draftQtyByItem.get(itemId) ?? 0), 0) };
  };

  // With no search typed, show only what the day's list still wants, biggest
  // shortfall first. The catalogue holds every SKU the marketplaces have ever
  // sent; making a buyer scroll all of it to reach the ~150 on today's list
  // is the "choosing items again and again" problem. Typing still searches
  // everything, for the off-list buy.
  const pickerItems = useMemo(() => {
    const all = itemsQuery.data?.items ?? [];
    if (itemQuery.trim() !== '') return all;
    const left = (id: string) =>
      Math.max(qtyOf(needByItem.get(id)?.remaining) - (draftQtyByItem.get(id) ?? 0), 0);
    const needed = all.filter((i) => left(i.id) > 0);
    if (needed.length === 0) return all;
    return needed.sort((a, b) => left(b.id) - left(a.id));
  }, [itemsQuery.data, itemQuery, needByItem, draftQtyByItem]);

  const total = useMemo(() => linesTotal(lines), [lines]);
  const itemName = (row: { nameEn: string; nameHi?: string }) =>
    lang === 'hi' && row.nameHi ? row.nameHi : row.nameEn;

  const goBack = () => {
    setError(null);
    if (step === 'lines') {
      // Leaving the form throws the basket away. Worth one question when there
      // is something to lose: a stray back press at the mandi should not cost a
      // buyer the six lines they have just entered.
      if (lines.length > 0) {
        Alert.alert(t('discardPurchaseTitle'), t('discardPurchaseBody'), [
          { text: t('cancel'), style: 'cancel' },
          { text: t('discard'), style: 'destructive', onPress: onClose },
        ]);
        return;
      }
      onClose();
    } else if (step === 'vendor') setStep(vendorReturnTo);
    else if (step === 'pickItem') setStep('lines');
    else if (step === 'editLine') setStep(editLineReturnTo);
    else if (step === 'payment') setStep('lines');
    else if (step === 'deviations') setStep('payment');
  };

  /**
   * The phone's own back button must do what the on-screen one does.
   *
   * Without this it fell through to the navigator, which unmounted the whole
   * flow: pressing back on the item search — one screen in — threw the buyer
   * out to the home tiles and silently discarded every line already entered.
   * The in-app "‹ Back" was wired up, so the bug only showed for anyone using
   * the gesture or button, which on a phone is most people.
   *
   * The ref keeps the subscription stable while still calling the CURRENT
   * goBack; subscribing to a value that changes every render would swap the
   * handler constantly and can drop a press in between.
   */
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBackRef.current();
      return true; // handled — do not let the navigator unmount the flow
    });
    return () => sub.remove();
  }, []);

  // Quantity expressed in the unit the RATE is quoted in — the item's base
  // unit. Everything below prices against this, exactly as the server does.
  const baseQtyForLine = (() => {
    const q = parsePositive(qtyText);
    if (q === null) return null;
    const f = buyFactor ?? 1;
    const b = q * f;
    return b > 0 ? b : null;
  })();

  /**
   * Rate and total are two views of one number, so editing either fills the
   * other in. Only the edited field drives; the derived one is recomputed, so
   * they can never drift apart on screen.
   *
   * The rate is what the server stores and it is NUMERIC(12,2), so a total that
   * does not divide evenly cannot be represented exactly. Rather than hide
   * that, the screen shows what the line will actually be booked at — see the
   * reconciliation note under the fields.
   */
  const onRateChange = (text: string) => {
    setRateText(text);
    const rate = parsePositive(text);
    setTotalText(rate !== null && baseQtyForLine !== null ? String(totalFromRate(baseQtyForLine, rate)) : '');
  };

  const onTotalChange = (text: string) => {
    setTotalText(text);
    const total = parsePositive(text);
    const derived = total !== null && baseQtyForLine !== null ? rateFromTotal(baseQtyForLine, total) : null;
    setRateText(derived !== null ? String(derived) : '');
  };

  // Changing the quantity or the unit invalidates whichever of the pair was
  // derived. The RATE is kept as the buyer's intent — a trader quotes a rate
  // and the total follows from how much you take — and the total is recomputed.
  const onQtyChange = (text: string) => {
    setQtyText(text);
    const q = parsePositive(text);
    const rate = parsePositive(rateText);
    const b = q !== null ? q * (buyFactor ?? 1) : null;
    setTotalText(rate !== null && b !== null && b > 0 ? String(totalFromRate(b, rate)) : '');
  };

  /**
   * Arriving from the buying list: open that item's quantity screen straight
   * away.
   *
   * This used to be triggered by picking a vendor, because the vendor was the
   * first screen. Moving the vendor onto the form left nothing consuming the
   * tapped item, so "Buy Avocado" opened an EMPTY basket and the item the
   * buyer chose vanished without a word.
   *
   * Runs once. The ref, not `pendingItem`, is the guard: clearing state inside
   * an effect that also depends on it re-runs the effect, and the buyer would
   * be dragged back into the editor every time they returned to the form.
   */
  const openedFromList = useRef(false);
  useEffect(() => {
    if (openedFromList.current || !pendingItem) return;
    // Wait for the catalogue rather than opening with a stand-in built from the
    // buying-list row. That stand-in carries no uomConversions, so the unit
    // chips found a single choice and did not render at all — on precisely the
    // path where converting matters most, since the list asks in the
    // marketplace's unit and the mandi sells in its own.
    const real = itemsQuery.data?.items.find((i) => i.id === pendingItem.itemId);
    if (!real && itemsQuery.isPending) return;
    openedFromList.current = true;
    startLine(
      real ?? {
        // Only if the item is genuinely not in the catalogue. Better a line
        // that can still be recorded than a buyer stuck at a stall.
        id: pendingItem.itemId,
        productCode: '',
        nameEn: pendingItem.nameEn,
        nameHi: pendingItem.nameHi,
        baseUom: pendingItem.baseUom,
        crateKg: 0,
      },
      // Back belongs on the purchase form: that is where this buyer is headed
      // and the only screen they have actually seen.
      'lines',
    );
    setPendingItem(null);
    // startLine is recreated each render; the ref above is what makes this safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingItem, itemsQuery.data, itemsQuery.isPending]);

  const startLine = (item: Item, backTo: Step = 'pickItem') => {
    setEditingItem(item);
    setQtyText('');
    setRateText('');
    setTotalText('');
    setProvisional(false);
    setCrates(0);
    // An item with more than one possible unit starts with NONE selected,
    // unless the buying list already said which one it wants. Defaulting to
    // the base unit meant a buyer who typed 216 meaning PIECES recorded 216
    // KG — the field said "Qty (kg)", but the unit was chosen for them and the
    // chips read as decoration. Same 5.7x error as the basket total, and just
    // as invisible until the stock count disagrees days later.
    const choices = availableUnits(item, startWithItem?.baseUom);
    const preferred = (startWithItem?.baseUom ?? '').trim();
    setBuyUom(choices.length > 1 && preferred === '' ? '' : (choices[0] ?? item.baseUom));
    setEditLineReturnTo(backTo);
    setStep('editLine');
  };

  const addLine = () => {
    if (!editingItem) return;
    if (unitChoices.length > 1 && buyUom.trim() === '') {
      setError(t('chooseUnitFirst'));
      return;
    }
    const qty = parsePositive(qtyText);
    const rate = parsePositive(rateText);
    if (qty === null || rate === null) {
      setError(t('enterValidAmount'));
      return;
    }
    setError(null);
    setLines((current) => [
      ...current,
      {
        itemId: editingItem.id,
        nameEn: editingItem.nameEn,
        nameHi: editingItem.nameHi,
        baseUom: editingItem.baseUom,
        qty,
        rate,
        rateStatus: provisional ? 'provisional' : 'final',
        cratesTaken: crates,
        // The unit travels with the line. Recording a "3 piece" buy against the
        // item's kg requirement would leave the piece line unbought forever —
        // progress matches a purchase to a buy line BY UNIT.
        ...(buyUom && buyUom.toLowerCase() !== editingItem.baseUom.toLowerCase()
          ? { uom: buyUom }
          : {}),
        // What the server multiplies qty by before pricing the line. `?? 1`
        // mirrors the server exactly: with no conversion for this unit it
        // leaves the quantity alone (pur/entries.go), so the money must too.
        baseFactor: buyFactor ?? 1,
        // Carried only when this line really is the grouped row the buyer
        // tapped. If they went on to pick a different item by hand the ids no
        // longer match, the group is dropped, and it saves as an ordinary
        // per-item purchase — the safe direction to fail in.
        ...(pendingItem?.buyGroup && pendingItem.itemId === editingItem.id
          ? { buyGroup: pendingItem.buyGroup }
          : {}),
      },
    ]);
    setStep('lines');
  };

  const handleResult = (res: SubmitPurchaseResult, payload: PurchasePayload) => {
    switch (res.status) {
      case 'created':
        setResult({ kind: 'saved', total: res.response.total });
        setStep('result');
        break;
      case 'queued':
        setResult({ kind: 'queued' });
        setStep('result');
        break;
      case 'requiresConfirmation':
        pendingPayloadRef.current = payload;
        setDeviations(res.flagged);
        setStep('deviations');
        break;
      case 'rejected':
        setError(res.message);
        break;
    }
  };

  const onSave = async () => {
    if (!vendor || !payKind) return;
    setError(null);
    let payload: PurchasePayload;
    try {
      const choice: PaymentChoice =
        payKind === 'credit'
          ? { kind: 'credit' }
          : payKind === 'full'
            ? { kind: 'full', mode: payMode, reference: reference.trim() }
            : {
                kind: 'partial',
                amount: Number(amountText.trim()),
                mode: payMode,
                reference: reference.trim(),
              };
      payload = buildPurchasePayload({
        vendorId: vendor.id,
        fulfilmentDate,
        lines: lines.map(({ nameEn: _en, nameHi: _hi, ...line }) => line),
        payment: choice,
      });
    } catch (e) {
      if (e instanceof PaymentValidationError) {
        setError(t(e.code));
        return;
      }
      throw e;
    }
    setSubmitting(true);
    const res = await submitPurchase(api, appOutbox, payload);
    setSubmitting(false);
    handleResult(res, payload);
  };

  const onConfirmAndSave = async () => {
    const previous = pendingPayloadRef.current;
    if (!previous) return;
    const payload: PurchasePayload = {
      ...previous,
      lines: markConfirmedLines(previous.lines, deviations),
    };
    setError(null);
    setSubmitting(true);
    const res = await submitPurchase(api, appOutbox, payload);
    setSubmitting(false);
    handleResult(res, payload);
  };

  // ---- step renderers ----

  if (step === 'result' && result) {
    return (
      <View style={styles.centered}>
        {result.kind === 'saved' ? (
          <>
            <StatusChip label={t('purchaseSaved')} tone="success" />
            <Text style={styles.resultTotal}>{formatINR(result.total)}</Text>
          </>
        ) : (
          <StatusChip label={t('willSync')} tone="warning" />
        )}
        <View style={styles.fullWidth}>
          <BigActionButton label={t('done')} onPress={onClose} testID="purchase-done" />
        </View>
      </View>
    );
  }

  const selectedWaste = vendor ? wasteByVendor.get(vendor.id) : undefined;
  const header = (
    <View style={styles.stepHeader}>
      <Pressable accessibilityRole="button" onPress={goBack} style={styles.backButton} testID="entry-back">
        <Text style={styles.backText}>‹ {t('back')}</Text>
      </Pressable>
      {vendor ? (
        <View style={styles.headerVendor}>
          <Text style={styles.vendorBadge}>{vendor.name}</Text>
          {selectedWaste && selectedWaste.buffer > 0 ? (
            <Text
              style={[styles.headerHint, { color: wasteColor(selectedWaste.pct) }]}
              testID="vendor-waste-hint"
            >
              ~{selectedWaste.pct}% waste · buy +{selectedWaste.buffer}%
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  if (step === 'vendor') {
    const query = vendorQuery.trim().toLowerCase();
    const vendors = (vendorsQuery.data?.vendors ?? []).filter(
      (v) => !query || v.name.toLowerCase().includes(query) || v.phone.includes(query),
    );
    return (
      <View style={styles.container}>
        {header}
        <View style={styles.section}>
          <Text style={styles.stepTitle}>{t('selectVendor')}</Text>
          <FieldInput
            label={t('searchVendor')}
            value={vendorQuery}
            onChangeText={setVendorQuery}
            testID="vendor-search"
          />
          {startWithItem ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllVendors((v) => !v)}
              testID="vendor-filter-toggle"
            >
              {/* Say which list is on screen and offer the other one. A silently
                  filtered list is worse than no filter: the buyer looks for a
                  vendor who is standing in front of them, does not find them,
                  and cannot tell whether the vendor is missing or hidden. */}
              <Text style={[styles.filterNote, noSuppliersAssigned && styles.filterWarn]}>
                {noSuppliersAssigned
                  ? t('noSuppliersAssigned')
                  : showAllVendors
                    ? `${t('showingAllVendors')} · ${t('showSuppliersOf')} ${startWithItem.nameEn}`
                    : `${t('showingSuppliersOf')} ${startWithItem.nameEn} · ${t('showAllVendors')}`}
              </Text>
            </Pressable>
          ) : null}
          {!showNewVendor ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setShowNewVendor(true);
                // Pre-fill the name with whatever the buyer already typed looking
                // for the vendor — they searched, did not find them, so the next
                // step is to add them under that name.
                if (!nvName.trim()) setNvName(vendorQuery.trim());
              }}
              style={styles.newVendorBtn}
              testID="new-vendor-open"
            >
              <Text style={styles.newVendorText}>{t('newVendor')}</Text>
            </Pressable>
          ) : (
            <View style={styles.newVendorForm} testID="new-vendor-form">
              <FieldInput label={t('vendorName')} value={nvName} onChangeText={setNvName} testID="nv-name" />
              <FieldInput
                label={t('phone')}
                value={nvPhone}
                onChangeText={setNvPhone}
                keyboardType="phone-pad"
                testID="nv-phone"
              />
              <Segmented<'mandi' | 'farm'>
                options={[
                  { value: 'mandi', label: t('vendorTypeMandi') },
                  { value: 'farm', label: t('vendorTypeFarm') },
                ]}
                value={nvType}
                onChange={setNvType}
                testID="nv-type"
              />
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              <BigActionButton
                label={nvBusy ? t('creatingVendor') : t('createVendor')}
                onPress={() => void createVendorNow()}
                loading={nvBusy}
                testID="nv-create"
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setShowNewVendor(false);
                  setError(null);
                }}
                style={styles.nvCancelBtn}
                testID="nv-cancel"
              >
                <Text style={styles.nvCancel}>{t('cancel')}</Text>
              </Pressable>
            </View>
          )}
        </View>
        <FlatList
          data={vendors}
          keyExtractor={(v) => v.id}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.emptyText}>{vendorsQuery.isPending ? t('loading') : '—'}</Text>
          }
          renderItem={({ item }) => {
            const w = wasteByVendor.get(item.id);
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setVendor(item);
                  // Straight back to whichever screen asked. Picking a vendor
                  // used to be the thing that opened the line editor; now the
                  // item opens it on arrival, so this screen does one job.
                  setStep(vendorReturnTo);
                }}
                style={({ pressed }) => [
                  styles.pickRow,
                  styles.pickRowSplit,
                  pressed && styles.pickRowPressed,
                ]}
                testID={`vendor-${item.id}`}
              >
                <View style={styles.pickMain}>
                  <Text style={styles.pickName}>{item.name}</Text>
                  <Text style={styles.pickMeta}>{item.phone}</Text>
                </View>
                {w ? (
                  <View style={styles.wasteCol}>
                    <Text style={[styles.wasteBadge, { color: wasteColor(w.pct) }]}>
                      {w.pct}% waste
                    </Text>
                    {w.buffer > 0 ? (
                      <Text style={styles.wasteBuffer}>buy +{w.buffer}%</Text>
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            );
          }}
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
          <FieldInput
            label={t('searchItem')}
            value={itemQuery}
            onChangeText={setItemQuery}
            testID="item-search"
          />
          {itemQuery.trim() === '' && (
            <Text style={styles.pickerScope} testID="picker-scope">
              {pickerItems.length} still to buy · type to search all items
            </Text>
          )}
        </View>
        <FlatList
          data={pickerItems}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.emptyText}>{itemsQuery.isPending ? t('loading') : '—'}</Text>
          }
          renderItem={({ item }) => {
            const f = fillByItem.get(item.id);
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => startLine(item)}
                style={({ pressed }) => [styles.pickRow, pressed && styles.pickRowPressed]}
                testID={`item-${item.id}`}
              >
                <Text style={styles.pickName}>{itemName(item)}</Text>
                <View style={styles.pickMetaRow}>
                  <Text style={styles.pickMeta}>{item.productCode}</Text>
                  {f && (
                    <Text
                      style={[styles.wasteBadge, { color: fillColor(f.pct) }]}
                      testID={`item-fill-${item.id}`}
                    >
                      {Math.round(f.pct)}% filled
                    </Text>
                  )}
                </View>
                {(() => {
                  const need = stillNeeded(item.id);
                  if (!need) return null;
                  const done = need.left <= 0;
                  return (
                    <Text
                      style={[styles.needLine, done ? styles.needDone : styles.needOpen]}
                      testID={`item-need-${item.id}`}
                    >
                      {done
                        ? `✓ ${need.row.required} ${need.row.baseUom} bought`
                        : `Buy ${need.left} ${need.row.baseUom} · of ${need.row.required} needed`}
                    </Text>
                  );
                })()}
              </Pressable>
            );
          }}
        />
      </View>
    );
  }

  if (step === 'editLine' && editingItem) {
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{itemName(editingItem)}</Text>
          {(() => {
            const need = stillNeeded(editingItem.id);
            if (!need) {
              return (
                <Text style={styles.needNotOnList} testID="edit-line-need">
                  Not on today&rsquo;s buying list
                </Text>
              );
            }
            const done = need.left <= 0;
            return (
              <View style={[styles.needBox, done ? styles.needBoxDone : styles.needBoxOpen]}>
                <Text
                  style={[styles.needTarget, done ? styles.needDone : styles.needOpen]}
                  testID="edit-line-need"
                >
                  {done
                    ? `✓ target met — ${need.row.required} ${need.row.baseUom} bought`
                    : `Buy ${need.left} ${need.row.baseUom}`}
                </Text>
                <Text style={styles.needBreakdown}>
                  needed {need.row.required} · bought {need.row.purchased}
                  {(draftQtyByItem.get(editingItem.id) ?? 0) > 0
                    ? ` · in this basket ${draftQtyByItem.get(editingItem.id)}`
                    : ''}{' '}
                  {need.row.baseUom}
                </Text>
                {/* What is already in the building, at the moment of committing
                    to buy more. Always shown, zero included — a hidden line
                    cannot distinguish "none in stock" from "this stopped
                    working", which is how the buy list's version was read.

                    In the ITEM's unit, which is not always the unit being
                    bought: stock is held per item, and a line counted in pieces
                    may be sitting on kilos. */}
                <Text style={styles.inStockLine} testID="edit-line-in-stock">
                  {t('inStock')} {need.row.onHand ?? '0'}{' '}
                  {need.row.onHandUom ?? need.row.baseUom}
                </Text>
              </View>
            );
          })()}
          {(() => {
            const f = fillByItem.get(editingItem.id);
            if (!f) return null;
            return (
              <Text
                style={[styles.fillHint, { color: fillColor(f.pct) }]}
                testID="edit-line-fill-hint"
              >
                only {Math.round(f.pct)}% of demand filled last month · short {Math.round(f.short)}
              </Text>
            );
          })()}
          {/* Reachable here too: arriving from the buying list goes straight to
              this screen, so the form's vendor row is never seen. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={vendor ? `${t('vendor')}: ${vendor.name}` : t('selectVendor')}
            onPress={() => {
              setVendorQuery('');
              setVendorReturnTo('editLine');
              setStep('vendor');
            }}
            style={({ pressed }) => [styles.vendorPickInline, pressed && styles.pickRowPressed]}
            testID="line-vendor-field"
          >
            <View style={styles.pickMain}>
              <Text style={styles.vendorPickLabel}>{t('vendor')}</Text>
              <Text style={vendor ? styles.pickName : styles.vendorPickEmpty}>
                {vendor ? vendor.name : t('selectVendor')}
              </Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
          {vendorNotListed ? (
            <Text style={styles.lineVendorWarn} testID="line-vendor-warning">
              {vendor?.name} — {t('vendorNotASupplier')}
            </Text>
          ) : null}
          {unitChoices.length > 1 ? (
            /* The buying list is written in the customer's units; the vendor
               sells in theirs. Making the buyer convert four sacks into kilos
               in their head while a trader waits is where a wrong number comes
               from — so they record what they actually bought.

               The unit the buying list asked for leads, so the default is
               already right and changing it is a deliberate act. */
            <View>
              <Text style={styles.unitRowLabel}>{t('boughtIn')}</Text>
              <View style={styles.unitRow}>
              {unitChoices.map((u) => {
                const on = u.toLowerCase() === buyUom.toLowerCase();
                return (
                  <Pressable
                    key={u}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={`Buy in ${u}`}
                    onPress={() => setBuyUom(u)}
                    style={[styles.unitChip, on && styles.unitChipOn]}
                    testID={`line-unit-${u}`}
                  >
                    <Text style={[styles.unitChipText, on && styles.unitChipTextOn]}>{u}</Text>
                  </Pressable>
                );
              })}
              </View>
            </View>
          ) : null}
          <FieldInput
            label={buyUom.trim() === '' ? t('chooseUnitFirst') : `${t('qtyLabel')} (${buyUom})`}
            value={qtyText}
            onChangeText={onQtyChange}
            keyboardType="decimal-pad"
            autoFocus
            testID="line-qty"
          />
          {buyFactor !== null && buyFactor !== 1 && parsePositive(qtyText) !== null ? (
            /* Show the multiplication rather than leaving the buyer to trust
               it — a wrong factor is otherwise invisible until the stock count
               disagrees days later. */
            <Text style={styles.filterNote} testID="line-crate-preview">
              = {(parsePositive(qtyText) ?? 0) * buyFactor} {editingItem.baseUom}
            </Text>
          ) : null}
          <FieldInput
            label={`${t('rateLabel')} (₹/${editingItem.baseUom})`}
            value={rateText}
            onChangeText={onRateChange}
            keyboardType="decimal-pad"
            testID="line-rate"
          />
          {/* The number actually agreed at the mandi is usually the total for
              the lot, not a rate. Either can be typed; the other follows. */}
          <FieldInput
            label={`${t('totalPaid')} (₹)`}
            value={totalText}
            onChangeText={onTotalChange}
            keyboardType="decimal-pad"
            testID="line-total"
          />
          {(() => {
            // What the line will be BOOKED at. The stored rate is rounded to
            // paise, so a total that does not divide evenly cannot be
            // represented exactly — ₹1000 over 37.8 kg is ₹26.46/kg, which
            // books as ₹1000.19. Silently booking a different number than the
            // buyer typed is how a khata balance stops matching the cash tin,
            // so the gap is shown instead of hidden.
            const rate = parsePositive(rateText);
            const typedTotal = parsePositive(totalText);
            if (rate === null || baseQtyForLine === null) return null;
            const booked = totalFromRate(baseQtyForLine, rate);
            const off = typedTotal !== null && totalIsRounded(baseQtyForLine, rate, typedTotal);
            return (
              <Text style={off ? styles.errorText : styles.filterNote} testID="line-booked">
                {round3(baseQtyForLine)} {editingItem.baseUom} × {formatINR(rate)} = {formatINR(booked)}
                {off ? ` — ${t('roundedFrom')} ${formatINR(typedTotal)}` : ''}
              </Text>
            );
          })()}
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>{t('rateProvisional')}</Text>
            <Switch
              value={provisional}
              onValueChange={setProvisional}
              trackColor={{ true: colors.brand, false: colors.border }}
              testID="line-provisional"
            />
          </View>
          <Stepper label={t('cratesTaken')} value={crates} onChange={setCrates} testID="line-crates" />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton label={t('addLine')} onPress={addLine} testID="line-add" />
        </ScrollView>
      </View>
    );
  }

  if (step === 'payment') {
    const showPayDetails = payKind === 'full' || payKind === 'partial';
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.stepTitle}>{t('payment')}</Text>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t('total')}</Text>
            <Text style={styles.totalValue}>{formatINR(total)}</Text>
          </View>
          <PayOption
            label={`${t('payFullNow')} · ${formatINR(total)}`}
            selected={payKind === 'full'}
            onPress={() => setPayKind('full')}
            testID="pay-full"
          />
          <PayOption
            label={t('payPartNow')}
            selected={payKind === 'partial'}
            onPress={() => setPayKind('partial')}
            testID="pay-partial"
          />
          <PayOption
            label={t('onCredit')}
            selected={payKind === 'credit'}
            onPress={() => setPayKind('credit')}
            testID="pay-credit"
          />
          {payKind === 'partial' ? (
            <FieldInput
              label={t('amountRupees')}
              value={amountText}
              onChangeText={setAmountText}
              keyboardType="decimal-pad"
              testID="pay-amount"
            />
          ) : null}
          {showPayDetails ? (
            <>
              <Text style={styles.fieldLabel}>{t('paymentMode')}</Text>
              <Segmented<PaymentMode>
                options={[
                  { value: 'cash', label: t('modeCash') },
                  { value: 'upi', label: t('modeUpi') },
                  { value: 'bank', label: t('modeBank') },
                ]}
                value={payMode}
                onChange={setPayMode}
                testID="pay-mode"
              />
              <FieldInput
                label={t('reference')}
                value={reference}
                onChangeText={setReference}
                testID="pay-reference"
              />
            </>
          ) : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton
            label={t('savePurchase')}
            onPress={() => void onSave()}
            disabled={!payKind}
            loading={submitting}
            testID="purchase-save"
          />
        </ScrollView>
      </View>
    );
  }

  if (step === 'deviations') {
    return (
      <View style={styles.container}>
        {header}
        <ScrollView contentContainerStyle={styles.form}>
          <StatusChip label={t('checkAndConfirm')} tone="warning" />
          {deviations.map((entry) => (
            <View key={entry.line} style={styles.deviationCard} testID={`deviation-${entry.line}`}>
              <Text style={styles.deviationLine}>
                {t('lineWord')} {entry.line}
              </Text>
              {(entry.deviations ?? []).map((message, i) => (
                <Text key={i} style={styles.deviationText}>
                  {String(message)}
                </Text>
              ))}
            </View>
          ))}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <BigActionButton
            label={t('confirmAndSave')}
            onPress={() => void onConfirmAndSave()}
            loading={submitting}
            testID="confirm-save"
          />
          <Pressable accessibilityRole="button" onPress={goBack} style={styles.cancelButton}>
            <Text style={styles.cancelText}>{t('cancel')}</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  // step === 'lines'
  return (
    <View style={styles.container}>
      {header}
      {/* Vendor lives on the form. Required to save, but not a gate to start:
          the buyer records the goods in front of them and names the trader
          when they have a moment. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={vendor ? `${t('vendor')}: ${vendor.name}` : t('selectVendor')}
        onPress={() => {
          setVendorQuery('');
          setVendorReturnTo('lines');
          setStep('vendor');
        }}
        style={({ pressed }) => [styles.vendorPick, pressed && styles.pickRowPressed]}
        testID="vendor-field"
      >
        <View style={styles.pickMain}>
          <Text style={styles.vendorPickLabel}>{t('vendor')}</Text>
          <Text style={vendor ? styles.pickName : styles.vendorPickEmpty}>
            {vendor ? vendor.name : t('selectVendor')}
          </Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
      <FlatList
        data={lines}
        keyExtractor={(_, index) => String(index)}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.emptyText}>—</Text>}
        renderItem={({ item, index }) => (
          <View style={styles.lineRow} testID={`line-${index}`}>
            <View style={styles.lineMain}>
              <Text style={styles.pickName}>{itemName(item)}</Text>
              {/* The quantity is labelled with the unit it was ENTERED in, not
                  the item's base unit — "4 kg" for 4 sacks was a lie. When the
                  two differ the converted figure is shown too, because that is
                  the number the rate is applied to. */}
              <Text style={styles.pickMeta}>
                {item.qty} {item.uom ?? item.baseUom}
                {item.baseFactor && item.baseFactor !== 1
                  ? ` (${round3(item.qty * item.baseFactor)} ${item.baseUom})`
                  : ''}
                {' × '}{formatINR(item.rate)}/{item.baseUom} = {formatINR(lineAmount(item))}
              </Text>
              <View style={styles.lineChips}>
                {item.rateStatus === 'provisional' ? (
                  <StatusChip label={t('provisional')} tone="warning" />
                ) : null}
                {item.cratesTaken > 0 ? (
                  <StatusChip label={`${t('cratesTaken')}: ${item.cratesTaken}`} tone="info" />
                ) : null}
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setLines((current) => current.filter((_, i) => i !== index))}
              style={styles.removeButton}
              testID={`line-remove-${index}`}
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
            testID="add-item"
          >
            <Text style={styles.addItemText}>+ {t('addItem')}</Text>
          </Pressable>
        }
      />
      <View style={styles.footer}>
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>{t('total')}</Text>
          <Text style={styles.totalValue}>{formatINR(total)}</Text>
        </View>
        {lines.length > 0 && !vendor ? (
          <Text style={styles.errorText} testID="vendor-required">
            {t('vendorRequired')}
          </Text>
        ) : null}
        <BigActionButton
          label={t('continueToPayment')}
          onPress={() => setStep('payment')}
          disabled={lines.length === 0 || !vendor}
          testID="to-payment"
        />
      </View>
    </View>
  );
}

/** One of the three big payment choices (56dp targets). */
function PayOption({
  label,
  selected,
  onPress,
  testID,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.payOption, selected && styles.payOptionSelected]}
      testID={testID}
    >
      <Text style={[styles.payOptionText, selected && styles.payOptionTextSelected]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The vendor row on the purchase form. Sized like the other tap targets so
  // it reads as a field to fill in, not a heading.
  vendorPick: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    padding: spacing.md,
    minHeight: touch.minTarget,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  vendorPickInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    minHeight: touch.minTarget,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    marginBottom: spacing.sm,
  },
  vendorPickLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  vendorPickEmpty: {
    fontSize: typography.bodyLarge,
    color: colors.textSecondary,
  },
  chevron: {
    fontSize: typography.display,
    color: colors.brand,
    fontWeight: '700',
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
  vendorBadge: {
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
  pickMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  pickerScope: {
    fontSize: typography.body,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  needLine: {
    fontSize: typography.body,
    fontWeight: '700',
    marginTop: spacing.xs,
  },
  needOpen: { color: '#8A5A00' },
  needDone: { color: '#3B6D11' },
  needBox: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
  },
  needBoxOpen: { backgroundColor: '#FFF6E5', borderColor: '#E5C27A' },
  needBoxDone: { backgroundColor: '#EDF6E6', borderColor: '#A8CC8C' },
  needTarget: {
    fontSize: typography.title,
    fontWeight: '700',
  },
  inStockLine: {
    marginTop: 4,
    fontSize: 14,
    color: colors.textSecondary,
  },
  needBreakdown: {
    fontSize: typography.body,
    color: colors.textSecondary,
    marginTop: 2,
  },
  needNotOnList: {
    fontSize: typography.body,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  fillHint: {
    fontSize: typography.body,
    fontWeight: '700',
    marginTop: -spacing.xs,
    marginBottom: spacing.sm,
  },
  pickRowSplit: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  pickMain: {
    flex: 1,
    gap: spacing.xs,
  },
  wasteCol: {
    alignItems: 'flex-end',
  },
  wasteBadge: {
    fontSize: typography.body,
    fontWeight: '700',
  },
  wasteBuffer: {
    fontSize: typography.body,
    color: colors.textSecondary,
  },
  headerVendor: {
    flexShrink: 1,
    alignItems: 'flex-end',
  },
  headerHint: {
    fontSize: typography.body,
    fontWeight: '600',
  },
  lineVendorWarn: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.warning,
    marginBottom: spacing.sm,
  },
  filterWarn: {
    color: colors.warning,
    fontWeight: '700',
  },
  filterNote: {
    fontSize: typography.caption,
    color: colors.brand,
    marginTop: spacing.xs,
  },
  newVendorBtn: {
    marginTop: spacing.sm,
    minHeight: touch.minTarget,
    justifyContent: 'center',
  },
  newVendorText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.brand,
  },
  newVendorForm: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand,
    backgroundColor: colors.brandLight,
    gap: spacing.sm,
  },
  nvCancelBtn: {
    minHeight: touch.minTarget,
    justifyContent: 'center',
    alignItems: 'center',
  },
  nvCancel: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  emptyText: {
    fontSize: typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.lg,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: touch.minTarget,
  },
  switchLabel: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textPrimary,
    flexShrink: 1,
  },
  fieldLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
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
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  totalLabel: {
    fontSize: typography.bodyLarge,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  totalValue: {
    fontSize: typography.display,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  payOption: {
    minHeight: touch.bigButtonHeight,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  payOptionSelected: {
    borderColor: colors.brand,
    backgroundColor: colors.brandLight,
  },
  payOptionText: {
    fontSize: typography.bodyLarge,
    fontWeight: '700',
    color: colors.textPrimary,
    textAlign: 'center',
  },
  payOptionTextSelected: {
    color: colors.brandDark,
  },
  errorText: {
    color: colors.danger,
    fontSize: typography.body,
    fontWeight: '600',
  },
  deviationCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  deviationLine: {
    fontSize: typography.body,
    fontWeight: '700',
    color: colors.warning,
  },
  deviationText: {
    fontSize: typography.body,
    color: colors.textPrimary,
  },
  cancelButton: {
    minHeight: touch.minTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    color: colors.textSecondary,
    fontSize: typography.bodyLarge,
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
  resultTotal: {
    fontSize: typography.display,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  unitRowLabel: {
    fontSize: typography.body,
    color: colors.textSecondary,
    fontWeight: '600',
    marginBottom: spacing.xs,
  },
  unitRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
  unitChip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    // Generous, because this is tapped with a thumb in a mandi.
    paddingVertical: 10,
  },
  unitChipOn: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  unitChipText: {
    fontSize: 15,
    color: colors.textPrimary,
  },
  unitChipTextOn: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  fullWidth: {
    width: '100%',
  },
});

export default NewPurchaseView;
