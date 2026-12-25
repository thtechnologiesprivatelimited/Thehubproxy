/**
 * In-memory mock backend for demo mode (VITE_MOCK_AUTH=1).
 *
 * The api() wrapper consults handleMock() instead of fetch() when mock
 * mode is on. Fixtures are seeded once per page load; mutations append
 * to the same in-memory stores so the demo stays consistent within a
 * session (create an item → it appears in the list, record a payment →
 * the khata and outstanding views update).
 */

import { ApiError } from './api'
import { isoDateLocal } from './format'
import type {
  AppUser,
  AuditEntry,
  Channel,
  ChannelStore,
  CrmContact,
  CrmEntityType,
  CrmNote,
  CrmReminder,
  DispatchSummary,
  Driver,
  FillRateRow,
  ImportSummary,
  Indent,
  InvoiceDetail,
  InvoiceLine,
  InvoiceSummary,
  Item,
  ItemChannelLink,
  KhataEntry,
  KhataEntryType,
  LossChannel,
  PackingBoardWorker,
  PackingWorker,
  PlanLine,
  PoSummary,
  PurchaseEntry,
  QuarantineRow,
  RequirementItem,
  RequirementStoreLine,
  Role,
  RolePermissionLevel,
  RtvLine,
  RtvLineType,
  SalesRow,
  SegregationLine,
  SegregationStore,
  StockRow,
  StoreReportRow,
  TenantBranding,
  TenantConfig,
  TripLine,
  Vendor,
  WastageRow,
  WastageSource,
  WorkOrder,
  WorkOrderLine,
} from './apiTypes'

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

let seq = 1000
function nextId(prefix: string): string {
  return `${prefix}_${seq++}`
}

function money(n: number): string {
  return n.toFixed(2)
}

function delay(ms = 150): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** Numeric-as-string field: '' / undefined → null, numbers stringified. */
function numStr(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v === 'string' && v.trim() !== '') return v.trim()
  return null
}

/** Accepts "A100, A-100X" or ["A100","A-100X"]. */
function parseAliases(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((a) => String(a).trim()).filter(Boolean)
  if (typeof v === 'string') {
    return v
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
  }
  return []
}

/* ------------------------------------------------------------------ */
/* Fixtures — channels & stores                                       */
/* ------------------------------------------------------------------ */

const channels: Channel[] = [
  {
    id: 'ch_blinkit',
    name: 'Blinkit',
    code: 'BLK',
    idScheme: 'store_code',
    adapterKey: 'blinkit_csv_v2',
    activeFormatVersion: 2,
    status: 'active',
  },
  {
    id: 'ch_flipkart',
    name: 'Flipkart Minutes',
    code: 'FLP',
    idScheme: 'facility_id',
    adapterKey: 'flipkart_xlsx_v1',
    activeFormatVersion: 1,
    status: 'active',
  },
  {
    id: 'ch_zepto',
    name: 'Zepto',
    code: 'ZPT',
    idScheme: 'store_code',
    adapterKey: 'zepto_csv_v1',
    activeFormatVersion: 3,
    status: 'active',
  },
  {
    id: 'ch_swiggy',
    name: 'Swiggy Instamart',
    code: 'SWG',
    idScheme: 'pod_id',
    adapterKey: 'instamart_api_v1',
    activeFormatVersion: 1,
    status: 'active',
  },
]

const stores: ChannelStore[] = [
  { id: 'str_1', channelId: 'ch_blinkit', storeCode: 'BLR-KOR-01', name: 'Koramangala 5th Block', city: 'Bengaluru', address: '80 Feet Rd, 5th Block', autoCreated: false, status: 'active' },
  { id: 'str_2', channelId: 'ch_blinkit', storeCode: 'BLR-HSR-02', name: 'HSR Sector 2', city: 'Bengaluru', address: '27th Main, Sector 2', autoCreated: false, status: 'active' },
  { id: 'str_3', channelId: 'ch_blinkit', storeCode: 'BLR-WHT-09', name: 'Whitefield ITPL', city: 'Bengaluru', address: 'ITPL Main Rd', autoCreated: true, status: 'active' },
  { id: 'str_4', channelId: 'ch_flipkart', storeCode: 'FC-BLR-MIN-11', name: 'Minutes Bellandur', city: 'Bengaluru', address: 'Outer Ring Rd, Bellandur', autoCreated: false, status: 'active' },
  { id: 'str_5', channelId: 'ch_flipkart', storeCode: 'FC-BLR-MIN-14', name: 'Minutes Indiranagar', city: 'Bengaluru', address: '100 Feet Rd, Indiranagar', autoCreated: true, status: 'active' },
  { id: 'str_6', channelId: 'ch_zepto', storeCode: 'ZS-101', name: 'Jayanagar 4th Block', city: 'Bengaluru', address: '11th Main, Jayanagar', autoCreated: false, status: 'active' },
  { id: 'str_7', channelId: 'ch_zepto', storeCode: 'ZS-118', name: 'Marathahalli Bridge', city: 'Bengaluru', address: 'Varthur Main Rd', autoCreated: false, status: 'active' },
  { id: 'str_8', channelId: 'ch_swiggy', storeCode: 'POD-BLR-21', name: 'Instamart Domlur', city: 'Bengaluru', address: 'Old Airport Rd, Domlur', autoCreated: false, status: 'active' },
  { id: 'str_9', channelId: 'ch_swiggy', storeCode: 'POD-BLR-29', name: 'Instamart Yelahanka', city: 'Bengaluru', address: 'NH 44 Service Rd, Yelahanka', autoCreated: true, status: 'active' },
]

// Delete-guard heuristic (FR-CHN-06): the seeded channels and stores stand in
// for records that already carry purchase/dispatch/invoice history, so the
// mock blocks deleting them exactly as the backend would. Anything the user
// creates in this session (ids minted by nextId, e.g. str_1000, ch_1001) has
// no history and deletes cleanly. We snapshot the seeded ids at load so a
// freshly-added store never inherits the "in use" flag.
const seededStoreIds = new Set(stores.map((s) => s.id))
const seededChannelIds = new Set(channels.map((c) => c.id))

/* ------------------------------------------------------------------ */
/* Fixtures — items & channel links                                   */
/* ------------------------------------------------------------------ */

const items: Item[] = [
  {
    id: 'itm_apple', productCode: 'A100', nameEn: 'Apple Shimla', nameHi: 'seb',
    category: 'Fruit', baseUom: 'kg', uomConversions: { crate: 20 },
    bufferPct: '5', wastagePctOverride: null, wastagePctLearned: '2.4', crateKg: '20',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '80', rateBandMax: '140', maxEntryQty: '500', status: 'active',
    aliases: ['A-100X', 'SEB', 'APL-SH'],
  },
  {
    id: 'itm_beans', productCode: 'B110', nameEn: 'Beans French', nameHi: 'sem',
    category: 'Vegetable', baseUom: 'kg', uomConversions: { crate: 12 },
    bufferPct: '8', wastagePctOverride: '6', wastagePctLearned: '4.8', crateKg: '12',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '40', rateBandMax: '90', maxEntryQty: '300', status: 'active',
    aliases: ['BNS', 'FR-BEAN'],
  },
  {
    id: 'itm_okra', productCode: 'O200', nameEn: 'Okra', nameHi: 'bhindi',
    category: 'Vegetable', baseUom: 'kg', uomConversions: { crate: 10 },
    bufferPct: '10', wastagePctOverride: null, wastagePctLearned: '7.2', crateKg: '10',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '30', rateBandMax: '70', maxEntryQty: '250', status: 'active',
    aliases: ['OKR', 'LADYFINGER'],
  },
  {
    id: 'itm_tomato', productCode: 'T300', nameEn: 'Tomato hybrid', nameHi: 'tamatar',
    category: 'Vegetable', baseUom: 'kg', uomConversions: { crate: 25 },
    bufferPct: '6', wastagePctOverride: '5', wastagePctLearned: '5.6', crateKg: '25',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '18', rateBandMax: '42', maxEntryQty: '800', status: 'active',
    aliases: ['TOM-HY', 'T-300'],
  },
  {
    id: 'itm_onion', productCode: 'N310', nameEn: 'Onion Nashik', nameHi: 'pyaaz',
    category: 'Vegetable', baseUom: 'kg', uomConversions: { bag: 50 },
    bufferPct: '4', wastagePctOverride: null, wastagePctLearned: '1.8', crateKg: '30',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '15', rateBandMax: '35', maxEntryQty: '1000', status: 'active',
    aliases: ['ONION-N', 'PYZ'],
  },
  {
    id: 'itm_potato', productCode: 'P320', nameEn: 'Potato', nameHi: 'aloo',
    category: 'Vegetable', baseUom: 'kg', uomConversions: { bag: 50 },
    bufferPct: '3', wastagePctOverride: null, wastagePctLearned: '1.2', crateKg: '30',
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '12', rateBandMax: '28', maxEntryQty: '1000', status: 'active',
    aliases: ['POT', 'ALU'],
  },
  {
    id: 'itm_coriander', productCode: 'C400', nameEn: 'Coriander bunch', nameHi: 'dhaniya',
    category: 'Herb', baseUom: 'bunch', uomConversions: null,
    bufferPct: '12', wastagePctOverride: null, wastagePctLearned: '9.5', crateKg: null,
    catchWeight: false, nominalPackWeight: null, weightVariancePct: null,
    rateBandMin: '5', rateBandMax: '15', maxEntryQty: '600', status: 'active',
    aliases: ['DHANIA', 'COR-BN'],
  },
  {
    id: 'itm_watermelon', productCode: 'W500', nameEn: 'Watermelon kiran', nameHi: 'tarbooz',
    category: 'Fruit', baseUom: 'piece', uomConversions: null,
    bufferPct: '2', wastagePctOverride: null, wastagePctLearned: '3.1', crateKg: null,
    catchWeight: true, nominalPackWeight: '3.5', weightVariancePct: '15',
    rateBandMin: '20', rateBandMax: '45', maxEntryQty: '200', status: 'inactive',
    aliases: ['WMELON', 'KIRAN'],
  },
]

interface MockLink extends ItemChannelLink {
  itemId: string
}

const links: MockLink[] = [
  { id: 'lnk_1', itemId: 'itm_apple', channelId: 'ch_blinkit', channelCode: 'BLK-APL-01', channelName: 'Apple Shimla (1 kg)', channelPrice: '165', qualitySpec: '80–90 mm, Grade A', packQty: null, nominalPackWeight: '0.18', weightVariancePct: '20', purchaseUom: '', status: 'active' },
  { id: 'lnk_2', itemId: 'itm_apple', channelId: 'ch_zepto', channelCode: 'ZP-88121', channelName: 'Apple Shimla Premium', channelPrice: '158', qualitySpec: 'Grade A, no bruising', packQty: null, nominalPackWeight: '0.18', weightVariancePct: '5', purchaseUom: '', status: 'active' },
  { id: 'lnk_3', itemId: 'itm_tomato', channelId: 'ch_blinkit', channelCode: 'BLK-TOM-04', channelName: 'Tomato Hybrid (1 kg)', channelPrice: '32', qualitySpec: 'Firm, half-ripe', packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_4', itemId: 'itm_tomato', channelId: 'ch_flipkart', channelCode: 'FK-VEG-2210', channelName: 'Tomato Local 1kg', channelPrice: '30', qualitySpec: null, packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_5', itemId: 'itm_tomato', channelId: 'ch_swiggy', channelCode: 'IM-40021', channelName: 'Tomato Hybrid', channelPrice: '33', qualitySpec: 'No blemish, medium size', packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_6', itemId: 'itm_onion', channelId: 'ch_blinkit', channelCode: 'BLK-ONI-02', channelName: 'Onion Nashik (1 kg)', channelPrice: '24', qualitySpec: '55 mm+', packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_7', itemId: 'itm_onion', channelId: 'ch_zepto', channelCode: 'ZP-88240', channelName: 'Onion Regular', channelPrice: '26', qualitySpec: null, packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_8', itemId: 'itm_okra', channelId: 'ch_swiggy', channelCode: 'IM-40077', channelName: 'Bhindi (500 g)', channelPrice: '28', qualitySpec: 'Tender, under 10 cm', packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
  { id: 'lnk_9', itemId: 'itm_potato', channelId: 'ch_flipkart', channelCode: 'FK-VEG-2244', channelName: 'Potato 1kg', channelPrice: '22', qualitySpec: null, packQty: null, nominalPackWeight: null, weightVariancePct: null, purchaseUom: '', status: 'active' },
]

interface MockItemAudit {
  id: string
  itemId: string
  userName: string | null
  action: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  ts: string
}

const itemAudit: MockItemAudit[] = [
  { id: 'iaud_1', itemId: 'itm_apple', userName: 'Rajesh Sharma', action: 'item.updated', before: { bufferPct: '4' }, after: { bufferPct: '5' }, ts: '2026-07-14T09:12:00.000Z' },
  { id: 'iaud_2', itemId: 'itm_apple', userName: 'Rajesh Sharma', action: 'item.channel_link_added', before: null, after: { channelCode: 'BLK-APL-01', channelName: 'Apple Shimla (1 kg)' }, ts: '2026-07-14T09:15:00.000Z' },
  { id: 'iaud_3', itemId: 'itm_apple', userName: 'Rajesh Sharma', action: 'item.updated', before: { uomConversions: { crate: 20 } }, after: { uomConversions: { crate: 20, pack: 0.5 } }, ts: '2026-07-15T11:02:00.000Z' },
]

// item <- vendor purchases (stock-ins) for the items-list vendor filter
// (FR-ITM-10) and the rate-band suggestion (FR-ITM-16). rate is the per-kg
// purchase rate; the suggestion takes min/max/count over the trailing 30 days.
// itm_okra's Ramesh purchase is intentionally >30 days old (excluded from both
// the vendor filter and the rate-band window). Apple/tomato carry a couple of
// in-window rows so the suggested band spans a real range.
const stockIns: { itemId: string; vendorId: string; date: string; rate: string }[] = [
  { itemId: 'itm_apple', vendorId: 'vnd_ramesh', date: '2026-07-10', rate: '78' },
  { itemId: 'itm_apple', vendorId: 'vnd_ramesh', date: '2026-07-13', rate: '92' },
  { itemId: 'itm_apple', vendorId: 'vnd_azadpur', date: '2026-07-15', rate: '85' },
  { itemId: 'itm_tomato', vendorId: 'vnd_ramesh', date: '2026-07-12', rate: '24' },
  { itemId: 'itm_tomato', vendorId: 'vnd_ramesh', date: '2026-07-14', rate: '31' },
  { itemId: 'itm_beans', vendorId: 'vnd_hopcoms', date: '2026-07-08', rate: '46' },
  { itemId: 'itm_onion', vendorId: 'vnd_azadpur', date: '2026-07-05', rate: '18' },
  { itemId: 'itm_potato', vendorId: 'vnd_azadpur', date: '2026-07-14', rate: '22' },
  { itemId: 'itm_okra', vendorId: 'vnd_ramesh', date: '2026-05-01', rate: '40' },
]

// Per-item activity fixture (FR-ITM-11). Numbers are for a 30-day window and a
// base value the handler scales down for shorter windows (so 7/9/30 differ in
// the demo). currentStock is the live on-hand total and is NOT windowed.
const itemActivity30: Record<
  string,
  { purchased: number; packed: number; dispatched: number; wastage: number; currentStock: number }
> = {
  itm_apple: { purchased: 1200, packed: 940, dispatched: 880, wastage: 46, currentStock: 320 },
  itm_tomato: { purchased: 640, packed: 500, dispatched: 470, wastage: 28, currentStock: 150 },
  itm_beans: { purchased: 300, packed: 240, dispatched: 220, wastage: 15, currentStock: 60 },
  itm_onion: { purchased: 900, packed: 720, dispatched: 680, wastage: 20, currentStock: 210 },
  itm_potato: { purchased: 1500, packed: 1200, dispatched: 1150, wastage: 35, currentStock: 400 },
}

function publicLink(l: MockLink): ItemChannelLink {
  return {
    id: l.id,
    channelId: l.channelId,
    channelCode: l.channelCode,
    channelName: l.channelName,
    packQty: l.packQty,
    nominalPackWeight: l.nominalPackWeight ?? null,
    weightVariancePct: l.weightVariancePct,
    purchaseUom: l.purchaseUom,
    channelPrice: l.channelPrice,
    qualitySpec: l.qualitySpec,
    status: l.status,
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures — vendors & khata                                         */
/* ------------------------------------------------------------------ */
/* Each ledger's runningBalance chain is arithmetically consistent and
 * ends at the vendor's current balance. */

const vendors: Vendor[] = [
  { id: 'vnd_ramesh', name: 'Ramesh & Sons', type: 'mandi', phone: '98860 11223', address: 'Shop 14, Binny Mills Mandi', gstin: '29ABCFR1234K1Z5', openingBalance: '50000.00', status: 'active', balance: '145200.00' },
  { id: 'vnd_hopcoms', name: 'Hopcoms Farm Collective', type: 'farm', phone: '99450 33810', address: 'Doddaballapur Rd, Rajanukunte', gstin: '', openingBalance: '15000.00', status: 'active', balance: '23800.00' },
  { id: 'vnd_azadpur', name: 'Azadpur Traders', type: 'mandi', phone: '98101 77442', address: 'Gate 3, Yeshwanthpur APMC', gstin: '29AAGFA9012M1Z3', openingBalance: '30000.00', status: 'active', balance: '86450.50' },
  { id: 'vnd_greenvalley', name: 'Green Valley Farms', type: 'farm', phone: '97390 55671', address: 'Bagepalli, Chikkaballapur', gstin: '', openingBalance: '0.00', status: 'active', balance: '-12000.00' },
  { id: 'vnd_krmarket', name: 'K R Market Commission', type: 'mandi', phone: '98450 20976', address: 'Stall 7, K R Market', gstin: '29AABCK4455P1Z9', openingBalance: '20000.00', status: 'active', balance: '0.00' },
]

const khata: Record<string, KhataEntry[]> = {
  vnd_ramesh: [
    { ts: '2026-06-01T09:00:00.000+05:30', type: 'opening_balance', delta: '50000.00', runningBalance: '50000.00', meta: null },
    { ts: '2026-06-18T07:40:00.000+05:30', type: 'stock_in_credit', delta: '82400.00', runningBalance: '132400.00', meta: { grn: 'GRN-1042' } },
    { ts: '2026-06-25T18:12:00.000+05:30', type: 'vendor_payment', delta: '-40000.00', runningBalance: '92400.00', meta: { mode: 'upi', reference: 'UTR-991' } },
    { ts: '2026-07-04T07:55:00.000+05:30', type: 'stock_in_credit', delta: '56300.00', runningBalance: '148700.00', meta: { grn: 'GRN-1103' } },
    { ts: '2026-07-08T11:05:00.000+05:30', type: 'khata_adjustment', delta: '-2500.00', runningBalance: '146200.00', meta: { direction: 'debit', reason: 'Crate deposit returned' } },
    { ts: '2026-07-10T16:30:00.000+05:30', type: 'rate_correction', delta: '-1000.00', runningBalance: '145200.00', meta: { note: 'Tomato rate ₹26 → ₹24 on GRN-1103' } },
  ],
  vnd_hopcoms: [
    { ts: '2026-06-01T09:00:00.000+05:30', type: 'opening_balance', delta: '15000.00', runningBalance: '15000.00', meta: null },
    { ts: '2026-06-28T08:10:00.000+05:30', type: 'stock_in_credit', delta: '18800.00', runningBalance: '33800.00', meta: { grn: 'GRN-1077' } },
    { ts: '2026-07-06T17:45:00.000+05:30', type: 'vendor_payment', delta: '-10000.00', runningBalance: '23800.00', meta: { mode: 'cash' } },
  ],
  vnd_azadpur: [
    { ts: '2026-06-01T09:00:00.000+05:30', type: 'opening_balance', delta: '30000.00', runningBalance: '30000.00', meta: null },
    { ts: '2026-06-20T07:25:00.000+05:30', type: 'stock_in_credit', delta: '76450.50', runningBalance: '106450.50', meta: { grn: 'GRN-1058' } },
    { ts: '2026-07-01T12:00:00.000+05:30', type: 'vendor_payment', delta: '-20000.00', runningBalance: '86450.50', meta: { mode: 'bank', reference: 'NEFT-4471' } },
  ],
  vnd_greenvalley: [
    { ts: '2026-06-10T09:00:00.000+05:30', type: 'opening_balance', delta: '0.00', runningBalance: '0.00', meta: null },
    { ts: '2026-06-15T10:20:00.000+05:30', type: 'vendor_payment', delta: '-25000.00', runningBalance: '-25000.00', meta: { mode: 'upi', reference: 'UTR-7712', note: 'Advance for mango season' } },
    { ts: '2026-07-02T08:00:00.000+05:30', type: 'stock_in_credit', delta: '13000.00', runningBalance: '-12000.00', meta: { grn: 'GRN-1090' } },
  ],
  vnd_krmarket: [
    { ts: '2026-06-05T09:00:00.000+05:30', type: 'opening_balance', delta: '20000.00', runningBalance: '20000.00', meta: null },
    { ts: '2026-06-30T18:00:00.000+05:30', type: 'vendor_payment', delta: '-20000.00', runningBalance: '0.00', meta: { mode: 'cash' } },
  ],
}

function appendKhataEntry(
  vendor: Vendor,
  entry: { ts: string; type: KhataEntryType; delta: number; meta: Record<string, string> | null },
): void {
  const entries = khata[vendor.id] ?? (khata[vendor.id] = [])
  const next = Number(vendor.balance) + entry.delta
  entries.push({
    ts: entry.ts,
    type: entry.type,
    delta: money(entry.delta),
    runningBalance: money(next),
    meta: entry.meta,
  })
  vendor.balance = money(next)
}

/* ------------------------------------------------------------------ */
/* Fixtures — indents, quarantine & requirements (orders module)      */
/* ------------------------------------------------------------------ */

const TODAY = isoDateLocal()

interface MockIndent extends Indent {
  /** Internal flag: replace is blocked without admin override. */
  purchasingStarted: boolean
}

const indents: MockIndent[] = [
  {
    id: 'ind_2001',
    channelCode: 'BLK',
    fulfilmentDate: TODAY,
    source: 'xlsx upload',
    status: 'imported',
    summary: { rowsRead: 96, matched: 96, quarantined: 0, rejected: [] },
    createdAt: `${TODAY}T06:40:00.000+05:30`,
    openQuarantine: 0,
    purchasingStarted: true,
  },
  {
    id: 'ind_2002',
    channelCode: 'FLP',
    fulfilmentDate: TODAY,
    source: 'xlsx upload',
    status: 'needs_review',
    summary: {
      rowsRead: 75,
      matched: 70,
      quarantined: 3,
      rejected: [
        { RowNumber: 12, Reason: 'Store code FC-BLR-MIN-99 not found on Flipkart Minutes' },
        { RowNumber: 41, Reason: "Qty is not a number: 'ten'" },
      ],
    },
    createdAt: `${TODAY}T07:05:00.000+05:30`,
    openQuarantine: 3,
    purchasingStarted: false,
  },
]

function publicIndent(ind: MockIndent): Indent {
  return {
    id: ind.id,
    channelCode: ind.channelCode,
    fulfilmentDate: ind.fulfilmentDate,
    source: ind.source,
    status: ind.status,
    summary: ind.summary,
    createdAt: ind.createdAt,
    openQuarantine: ind.openQuarantine,
  }
}

interface MockQuarantineRow extends QuarantineRow {
  indentId: string
}

const quarantineRows: MockQuarantineRow[] = [
  {
    id: 'qr_1', indentId: 'ind_2002', channelCode: 'FK-VEG-9911',
    itemName: 'Palak Bunch 250g', storeCode: 'FC-BLR-MIN-11',
    qty: '18', uom: 'bunch', status: 'open',
  },
  {
    id: 'qr_2', indentId: 'ind_2002', channelCode: 'FK-FRT-7742',
    itemName: 'Apple Shimla Small', storeCode: 'FC-BLR-MIN-14',
    qty: '12', uom: 'kg', status: 'open',
  },
  {
    // A cut/processed SKU with no recipe yet — surfaces in the Cut & Process
    // "incoming cut items" panel to be turned into a basket.
    id: 'qr_cut', indentId: 'ind_2002', channelCode: 'FK-CUT-3310',
    itemName: 'Bitter Gourd Cut(Pack)', storeCode: 'FC-BLR-MIN-11',
    qty: '6', uom: 'piece', status: 'open',
  },
]

function publicQuarantineRow(row: MockQuarantineRow): QuarantineRow {
  return {
    id: row.id,
    channelCode: row.channelCode,
    itemName: row.itemName,
    storeCode: row.storeCode,
    qty: row.qty,
    uom: row.uom,
    status: row.status,
  }
}

function openQuarantineForDate(date: string): number {
  const ids = new Set(indents.filter((i) => i.fulfilmentDate === date).map((i) => i.id))
  return quarantineRows.filter((r) => ids.has(r.indentId) && r.status === 'open').length
}

/** Demand per date: itemId → channel code → qty (numbers internally). */
interface MockRequirement {
  itemId: string
  byChannel: Record<string, number>
}

const requirementsByDate: Record<string, MockRequirement[]> = {
  [TODAY]: [
    { itemId: 'itm_apple', byChannel: { BLK: 60, FLP: 40 } },
    { itemId: 'itm_beans', byChannel: { BLK: 30, FLP: 18 } },
    { itemId: 'itm_okra', byChannel: { BLK: 25 } },
    { itemId: 'itm_tomato', byChannel: { BLK: 120, FLP: 80 } },
    { itemId: 'itm_onion', byChannel: { BLK: 90, FLP: 60 } },
  ],
}

function publicRequirements(date: string): RequirementItem[] {
  const rows = requirementsByDate[date] ?? []
  const out: RequirementItem[] = []
  for (const req of rows) {
    const item = items.find((it) => it.id === req.itemId)
    if (!item) continue
    const byChannel: Record<string, string> = {}
    let total = 0
    for (const [code, qty] of Object.entries(req.byChannel)) {
      byChannel[code] = String(qty)
      total += qty
    }
    out.push({
      itemId: item.id,
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      baseUom: item.baseUom,
      totalQty: String(total),
      byChannel,
    })
  }
  return out
}

/** A fresh upload always "parses" to this summary + 2 quarantine rows. */
function simulateImport(indentId: string, channel: Channel): ImportSummary {
  quarantineRows.push(
    {
      id: nextId('qr'), indentId, channelCode: `${channel.code}-NEW-01`,
      itemName: 'Ginger 200g pack', storeCode: stores.find((s) => s.channelId === channel.id)?.storeCode ?? 'STORE-01',
      qty: '9', uom: 'kg', status: 'open',
    },
    {
      id: nextId('qr'), indentId, channelCode: `${channel.code}-NEW-02`,
      itemName: 'Mint bunch', storeCode: stores.find((s) => s.channelId === channel.id)?.storeCode ?? 'STORE-01',
      qty: '24', uom: 'bunch', status: 'open',
    },
  )
  return {
    rowsRead: 58,
    matched: 55,
    quarantined: 2,
    rejected: [{ RowNumber: 23, Reason: `Store code XX-999 not found on ${channel.name}` }],
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures — purchase plans                                          */
/* ------------------------------------------------------------------ */
/* Lines are recomputed from the requirements with the additive formula:
 *   gross = PO × (1 + (buffer% + wastage%) / 100)
 *   net   = gross − usable stock
 *   computed = net rounded up to whole crates (item.crateKg)
 * so every number in the "working" row stays arithmetically consistent. */

const usableStock: Record<string, number> = { itm_tomato: 12 }

const plansByDate: Record<string, PlanLine[]> = {}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/* Stock-count freshness + adjustment history (FR-STK-06 / FR-STK-12). Seeded so
 * the purchase-list "not counted recently" badge, the Stock page history, and
 * the M15 count-variance report are all populated in demo mode. */
const COUNT_STALENESS_DAYS = 7

const lastCountByItem: Record<string, string> = {
  itm_apple: isoDateLocal(),     // counted today → fresh
  itm_tomato: isoDateLocal(-2),  // counted 2 days ago → fresh
  itm_onion: isoDateLocal(-20),  // counted 20 days ago → stale
  // all other items: never counted → stale
}

interface MockAdjustment {
  id: string
  itemId: string
  nameEn: string
  grade: 'A' | 'B' | 'U'
  source: 'manual' | 'count'
  systemQty: string
  countedQty: string | null
  delta: string
  reason: string
  by: string | null
  at: string
}

const stockAdjustments: MockAdjustment[] = [
  {
    id: 'adj_seed_count', itemId: 'itm_apple', nameEn: 'Apple Shimla', grade: 'A',
    source: 'count', systemQty: '100', countedQty: '92', delta: '-8',
    reason: 'monthly cycle count', by: 'Supervisor User', at: `${isoDateLocal()}T07:15:00Z`,
  },
  {
    id: 'adj_seed_manual', itemId: 'itm_onion', nameEn: 'Onion Nashik', grade: 'B',
    source: 'manual', systemQty: '100', countedQty: null, delta: '-3',
    reason: 'damaged in storage', by: 'Admin', at: `${isoDateLocal(-1)}T18:40:00Z`,
  },
]

interface MockLot {
  lotId: string
  date: string
  vendorId: string
  vendorName: string
  received: string
  rate: string
  excessQty: string
  gradeA: string
  gradeB: string
  reject: string
  graded: boolean
  indents: { indentId: string; channel: string }[]
}

// Seeded lots for the lot view (FR-STK-11). Apple mirrors TC-STK-10: two lots
// from different vendors, one carrying excess-to-stock, both graded.
const stockLotsByItem: Record<string, MockLot[]> = {
  itm_apple: [
    {
      lotId: 'lot_apl_1', date: isoDateLocal(-1), vendorId: 'ven_lot_1', vendorName: 'Rahul Traders',
      received: '100', rate: '30', excessQty: '0', gradeA: '80', gradeB: '20', reject: '0',
      graded: true, indents: [{ indentId: 'ind_blk_apl', channel: 'BLINKIT' }],
    },
    {
      lotId: 'lot_apl_2', date: isoDateLocal(), vendorId: 'ven_lot_2', vendorName: 'Sunrise Mandi',
      received: '50', rate: '36', excessQty: '30', gradeA: '40', gradeB: '10', reject: '0',
      graded: true, indents: [{ indentId: 'ind_blk_apl', channel: 'BLINKIT' }],
    },
  ],
  itm_tomato: [
    {
      lotId: 'lot_tom_1', date: isoDateLocal(), vendorId: 'ven_lot_1', vendorName: 'Rahul Traders',
      received: '200', rate: '24', excessQty: '0', gradeA: '0', gradeB: '0', reject: '0',
      graded: false, indents: [{ indentId: 'ind_blk_tom', channel: 'BLINKIT' }],
    },
  ],
}

/* Crate & asset balances for the M8 dashboard (FR-CRT-06): vendor-side crates
 * owed and store-side outstanding per asset type, with returned/adjusted totals
 * (kept apart from physical returns) and ageing. The /crates handlers mutate
 * these. */
interface MockCrateStore { outstanding: number; returned: number; adjusted: number; ageDays: number }
const crateVendorBal: Record<string, { outstanding: number; ageDays: number }> = {
  vnd_ramesh: { outstanding: 8, ageDays: 6 },
  vnd_azadpur: { outstanding: 3, ageDays: 2 },
}
const crateStoreBal: Record<string, Record<string, MockCrateStore>> = {
  str_1: {
    crate: { outstanding: 10, returned: 6, adjusted: 0, ageDays: 4 },
    insulated_box: { outstanding: 2, returned: 4, adjusted: 0, ageDays: 4 },
  },
  str_4: { crate: { outstanding: 4, returned: 2, adjusted: 1, ageDays: 9 } },
  str_6: { crate: { outstanding: 15, returned: 0, adjusted: 0, ageDays: 16 } },
}
const crateOpeningSeeded = new Set<string>()

/** A nominal weighted-average rate per item for valuing count variances in the
 *  demo report (the backend uses the real stock-in weighted average). */
function mockRate(itemId: string): number {
  const rates: Record<string, number> = {
    itm_apple: 30, itm_tomato: 24, itm_onion: 18, itm_beans: 40, itm_okra: 22,
  }
  return rates[itemId] ?? 25
}

function countIsStale(itemId: string): boolean {
  const last = lastCountByItem[itemId]
  if (!last) return true
  return last < isoDateLocal(-COUNT_STALENESS_DAYS)
}

function generatePlan(date: string): number {
  const existing = plansByDate[date] ?? []
  const lines: PlanLine[] = []

  for (const req of publicRequirements(date)) {
    const item = items.find((it) => it.id === req.itemId)
    if (!item) continue

    const po = Number(req.totalQty)
    const buffer = Number(item.bufferPct ?? 0)
    const wastageSrc = item.wastagePctOverride !== null ? 'override' : 'learned'
    const wastage = Number(item.wastagePctOverride ?? item.wastagePctLearned ?? 0)
    const stock = usableStock[item.id] ?? 0
    const gross = round2(po * (1 + (buffer + wastage) / 100))
    const net = round2(Math.max(gross - stock, 0))

    let computed: number
    let rounding: string
    const crate = Number(item.crateKg ?? 0)
    if (crate > 0) {
      const crates = Math.ceil(net / crate)
      computed = round2(crates * crate)
      rounding = `${crates} crates × ${crate} ${item.baseUom}`
    } else {
      computed = Math.ceil(net)
      rounding = computed === net ? 'none' : `up to whole ${item.baseUom}`
    }

    const prev = existing.find((l) => l.itemId === item.id)
    const adjustedQty = prev?.adjustedQty ?? null
    const changedSinceAdjust =
      adjustedQty !== null &&
      prev !== undefined &&
      (prev.computedQty !== String(computed) || prev.changedSinceAdjust)

    lines.push({
      id: prev?.id ?? nextId('pln'),
      itemId: item.id,
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      baseUom: item.baseUom,
      computedQty: String(computed),
      adjustedQty,
      finalQty: adjustedQty ?? String(computed),
      inputs: {
        poQty: String(po),
        bufferPct: String(buffer),
        wastagePct: String(wastage),
        wastageSrc,
        usableStock: String(stock),
        gross: String(gross),
        net: String(net),
        rounding,
        formula: 'additive',
      },
      changedSinceAdjust,
      byChannel: req.byChannel,
      lastCountedAt: lastCountByItem[item.id] ?? null,
      countStale: countIsStale(item.id),
    })
  }

  plansByDate[date] = lines
  return lines.length
}

// Seed today's plan so the buying list has data on first visit.
generatePlan(TODAY)

/* ------------------------------------------------------------------ */
/* Fixtures — purchase entries (FR-PUR-11 edit + Admin correction)    */
/* ------------------------------------------------------------------ */
/* Two entries on TODAY: one still open (no stock-in → editable) and one
 * whose stock-in is confirmed (frozen to plain edit; only an Admin
 * correction can reverse it). Mirrors GET /purchases + the two write paths. */

const purchaseEntries: PurchaseEntry[] = [
  {
    id: 'pur_open', vendorId: 'vnd_ramesh', vendorName: 'Ramesh & Sons',
    datetime: `${TODAY}T06:20:00.000+05:30`, paymentStatus: 'credit', status: 'active',
    lines: [
      {
        id: 'purl_open_1', itemId: 'itm_apple', nameEn: 'Apple Shimla',
        qty: '120', uom: 'kg', rate: '95', rateStatus: 'final', amount: '11400',
        cratesTaken: 6, stockInId: null, planned: true, planLineId: null, deviation: null,
      },
    ],
  },
  {
    id: 'pur_confirmed', vendorId: 'vnd_azadpur', vendorName: 'Azadpur Traders',
    datetime: `${TODAY}T06:45:00.000+05:30`, paymentStatus: 'paid_full', status: 'active',
    lines: [
      {
        id: 'purl_conf_1', itemId: 'itm_tomato', nameEn: 'Tomato Hybrid',
        qty: '200', uom: 'kg', rate: '24', rateStatus: 'final', amount: '4800',
        cratesTaken: 8, stockInId: 'stk_conf_1', planned: true, planLineId: null, deviation: null,
      },
    ],
  },
]

/* ------------------------------------------------------------------ */
/* Fixtures — graded stock (B4)                                       */
/* ------------------------------------------------------------------ */
/* The packing availability check reserves work-order targets against a
 * flat 100 kg pool per item+grade, and /stock/current reports the same
 * pools, so both views stay consistent. */

const GRADED_POOL = 100

const gradedStock: Record<string, { A?: number; B?: number; P?: number; U?: number }> = {
  itm_apple: { A: GRADED_POOL, B: GRADED_POOL, P: 6 },
  itm_beans: { A: GRADED_POOL, B: GRADED_POOL },
  itm_okra: { A: GRADED_POOL, B: GRADED_POOL, U: 4 },
  itm_tomato: { A: GRADED_POOL, B: GRADED_POOL, P: 12 },
  itm_onion: { A: GRADED_POOL, B: GRADED_POOL },
  itm_potato: { A: GRADED_POOL, B: GRADED_POOL },
  itm_coriander: { A: GRADED_POOL, B: GRADED_POOL },
}

function stockCurrent(): StockRow[] {
  const out: StockRow[] = []
  for (const item of items) {
    const grades = gradedStock[item.id]
    if (!grades) continue
    const byGrade: StockRow['byGrade'] = {}
    let total = 0
    for (const [grade, qty] of Object.entries(grades)) {
      byGrade[grade as keyof StockRow['byGrade']] = String(qty)
      total += qty
    }
    out.push({
      itemId: item.id,
      nameEn: item.nameEn,
      baseUom: item.baseUom ?? 'kg',
      byGrade,
      total: String(total),
    })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Fixtures — packing workers, work orders & board (B4)               */
/* ------------------------------------------------------------------ */

/** Which channels each packer works (request: channel-based assignment).
 *  Empty everywhere = the pre-rota behaviour, work shared across all packers. */
const packerChannels: Record<string, string[]> = {}

const packingWorkers: PackingWorker[] = [
  { id: 'wkr_sunita', name: 'Sunita Devi', role: 'packer' },
  { id: 'wkr_manoj', name: 'Manoj Kumar', role: 'packer' },
  { id: 'wkr_ravi', name: 'Ravi Shankar', role: 'packer' },
  { id: 'wkr_asha', name: 'Asha Verma', role: 'supervisor' },
]

interface MockWorkOrder extends WorkOrder {
  fulfilmentDate: string
}

const workOrders: MockWorkOrder[] = [
  {
    id: 'wo_5001',
    fulfilmentDate: TODAY,
    assignedUserId: 'wkr_sunita',
    assignedName: 'Sunita Devi',
    status: 'in_progress',
    lines: [
      { id: 'wol_1', itemId: 'itm_apple', nameEn: 'Apple Shimla', nameHi: 'seb', grade: 'A', targetQty: '60', packCount: 60, storeCode: 'BLR-KOR-01', status: 'packed', atRisk: false, packedQty: '60' },
      { id: 'wol_2', itemId: 'itm_tomato', nameEn: 'Tomato hybrid', nameHi: 'tamatar', grade: 'A', targetQty: '100', packCount: 100, storeCode: 'BLR-KOR-01', status: 'in_progress', atRisk: true, packedQty: '75' },
      { id: 'wol_3', itemId: 'itm_onion', nameEn: 'Onion Nashik', nameHi: 'pyaaz', grade: 'A', targetQty: '90', packCount: 90, storeCode: 'BLR-KOR-01', status: 'packed', atRisk: false, packedQty: '92' },
    ],
  },
  {
    id: 'wo_5002',
    fulfilmentDate: TODAY,
    assignedUserId: 'wkr_manoj',
    assignedName: 'Manoj Kumar',
    status: 'completed',
    lines: [
      { id: 'wol_4', itemId: 'itm_apple', nameEn: 'Apple Shimla', nameHi: 'seb', grade: 'A', targetQty: '40', packCount: 40, storeCode: 'FC-BLR-MIN-11', status: 'packed', atRisk: false, packedQty: '40' },
      { id: 'wol_5', itemId: 'itm_beans', nameEn: 'Beans French', nameHi: 'sem', grade: 'B', targetQty: '18', packCount: 36, storeCode: 'FC-BLR-MIN-11', status: 'packed', atRisk: false, packedQty: '18' },
    ],
  },
]

/* Board contribution for workers whose work orders predate the seeded
 * fixtures — keeps a third worker on today's board without a third
 * work order in the list. */
const packingBoardBase: Record<
  string,
  Record<string, { target: number; packed: number; openLines: number; atRisk: number }>
> = {
  [TODAY]: {
    wkr_ravi: { target: 80, packed: 64, openLines: 1, atRisk: 0 },
  },
}

function publicWorkOrder(wo: MockWorkOrder): WorkOrder {
  return {
    id: wo.id,
    assignedName: wo.assignedName,
    assignedUserId: wo.assignedUserId,
    status: wo.status,
    lines: wo.lines,
  }
}

function packingBoard(date: string): PackingBoardWorker[] {
  const base = packingBoardBase[date] ?? {}
  const rows: PackingBoardWorker[] = []
  for (const worker of packingWorkers) {
    const seed = base[worker.id]
    let target = seed?.target ?? 0
    let packed = seed?.packed ?? 0
    let openLines = seed?.openLines ?? 0
    let atRisk = seed?.atRisk ?? 0
    let onBoard = seed !== undefined
    for (const wo of workOrders) {
      if (wo.fulfilmentDate !== date || wo.assignedUserId !== worker.id) continue
      onBoard = true
      for (const line of wo.lines) {
        target += Number(line.targetQty) || 0
        packed += Number(line.packedQty) || 0
        if (line.status !== 'packed') openLines += 1
        if (line.status === 'at_risk') atRisk += 1
      }
    }
    if (!onBoard) continue
    rows.push({
      userId: worker.id,
      name: worker.name,
      target: String(round2(target)),
      packed: String(round2(packed)),
      openLines,
      atRisk,
    })
  }
  return rows
}

/** Targets already allotted to work orders for this item+grade+date. */
function reservedQty(date: string, itemId: string, grade: string): number {
  let total = 0
  for (const wo of workOrders) {
    if (wo.fulfilmentDate !== date) continue
    for (const line of wo.lines) {
      if (line.itemId === itemId && line.grade === grade) {
        total += Number(line.targetQty) || 0
      }
    }
  }
  return total
}

/* ------------------------------------------------------------------ */
/* Fixtures — segregation (B4)                                        */
/* ------------------------------------------------------------------ */
/* Lines mirror today's packed work-order quantities per store; the
 * tomato shortfall (packed 75 vs PO 120) is the −45 delta.
 * FC-BLR-MIN-11 and BLR-HSR-02 are already complete — the seeded B5
 * dispatches (one confirmed, one draft) left from those stores. */

const segregationByDate: Record<string, SegregationStore[]> = {
  [TODAY]: [
    {
      storeId: 'str_1',
      storeCode: 'BLR-KOR-01',
      channel: 'Blinkit',
      complete: false,
      lines: [
        { id: 'sgl_1', itemId: 'itm_apple', nameEn: 'Apple Shimla', grade: 'A', packedQty: '60', confirmedQty: null, packCount: 12, labelStatus: 'printed', status: 'pending', poQty: '60', delta: '0' },
        { id: 'sgl_2', itemId: 'itm_tomato', nameEn: 'Tomato hybrid', grade: 'A', packedQty: '75', confirmedQty: null, packCount: 15, labelStatus: 'queued', status: 'pending', poQty: '120', delta: '-45' },
        { id: 'sgl_3', itemId: 'itm_onion', nameEn: 'Onion Nashik', grade: 'A', packedQty: '92', confirmedQty: null, packCount: 10, labelStatus: 'none', status: 'pending', poQty: '90', delta: '2' },
      ],
    },
    {
      storeId: 'str_4',
      storeCode: 'FC-BLR-MIN-11',
      channel: 'Flipkart',
      complete: true,
      lines: [
        { id: 'sgl_4', itemId: 'itm_apple', nameEn: 'Apple Shimla', grade: 'A', packedQty: '40', confirmedQty: '40', status: 'confirmed', poQty: '40', delta: '0' },
        { id: 'sgl_5', itemId: 'itm_beans', nameEn: 'Beans French', grade: 'B', packedQty: '18', confirmedQty: '18', status: 'confirmed', poQty: '18', delta: '0' },
      ],
    },
    {
      storeId: 'str_2',
      storeCode: 'BLR-HSR-02',
      channel: 'Blinkit',
      complete: true,
      lines: [
        { id: 'sgl_6', itemId: 'itm_okra', nameEn: 'Okra', grade: 'A', packedQty: '25', confirmedQty: '25', status: 'confirmed', poQty: '25', delta: '0' },
      ],
    },
  ],
}

/* ------------------------------------------------------------------ */
/* Fixtures — drivers & dispatches (B5)                               */
/* ------------------------------------------------------------------ */

/** Licences expiring within this many days get the amber pill. */
const LICENSE_WARN_DAYS = 30

interface MockDriver {
  userId: string
  name: string
  phone: string
  licenseNumber: string
  licenseExpiry: string
  address: string
  kycMediaIds: string[]
}

const drivers: MockDriver[] = [
  {
    userId: 'usr_drv_arun', name: 'Arun Patil', phone: '98453 22110',
    licenseNumber: 'KA05 20230012345', licenseExpiry: '2028-03-14',
    address: 'Peenya 2nd Stage, Bengaluru', kycMediaIds: ['med_kyc_11'],
  },
  {
    userId: 'usr_drv_salim', name: 'Salim Khan', phone: '99001 88374',
    // Always inside the warning window so the demo shows the amber pill.
    licenseNumber: 'KA03 20180098765', licenseExpiry: isoDateLocal(21),
    address: 'Frazer Town, Bengaluru', kycMediaIds: [],
  },
]

function publicDriver(d: MockDriver): Driver {
  return {
    userId: d.userId,
    name: d.name,
    phone: d.phone,
    licenseNumber: d.licenseNumber,
    licenseExpiry: d.licenseExpiry,
    expiringSoon: d.licenseExpiry <= isoDateLocal(LICENSE_WARN_DAYS),
  }
}

interface MockTripLine extends TripLine {
  /** Internal: ties trip lines to RTV lines and invoice lines. */
  itemId: string
}


interface MockDispatch {
  id: string
  fulfilmentDate: string
  driverUserId: string
  driverName: string
  driverPhone: string
  vehicleNumber: string
  gate: string
  status: 'draft' | 'confirmed'
  crates: number
  boxes: number
  departedAt?: string | null
  returnedAt?: string | null
  lines: MockTripLine[]
}

/* Trips mirror the segregation-complete stores: the confirmed trip took
 * FC-BLR-MIN-11's confirmed lines, the draft is loaded for BLR-HSR-02. */
const dispatches: MockDispatch[] = [
  {
    id: 'dsp_7001', fulfilmentDate: TODAY,
    driverUserId: 'usr_drv_arun', driverName: 'Arun Patil', driverPhone: '+91 98860 12345',
    vehicleNumber: 'KA01 AB 1234', gate: 'Gate 1', status: 'confirmed', crates: 14, boxes: 3,
    lines: [
      { id: 'dl_1', itemId: 'itm_apple', storeCode: 'FC-BLR-MIN-11', nameEn: 'Apple Shimla', nameHi: 'seb', grade: 'A', qty: '40' },
      { id: 'dl_2', itemId: 'itm_beans', storeCode: 'FC-BLR-MIN-11', nameEn: 'Beans French', nameHi: 'sem', grade: 'B', qty: '18' },
    ],
  },
  {
    id: 'dsp_7002', fulfilmentDate: TODAY,
    driverUserId: 'usr_drv_salim', driverName: 'Salim Khan', driverPhone: '+91 99000 67890',
    vehicleNumber: 'KA02 CD 5678', gate: 'Gate 2', status: 'draft', crates: 6, boxes: 1,
    lines: [
      { id: 'dl_3', itemId: 'itm_okra', storeCode: 'BLR-HSR-02', nameEn: 'Okra', nameHi: 'bhindi', grade: 'A', qty: '25' },
    ],
  },
]

function publicDispatch(d: MockDispatch): DispatchSummary {
  const stores = [...new Set(d.lines.map((l) => l.storeCode))].sort()
  const totalQty = d.lines.reduce((sum, l) => sum + Number(l.qty), 0)
  return {
    id: d.id,
    fulfilmentDate: d.fulfilmentDate,
    driverName: d.driverName,
    driverUserId: d.driverUserId,
    driverPhone: d.driverPhone,
    vehicleNumber: d.vehicleNumber,
    status: d.status,
    lines: d.lines.length,
    stores,
    totalQty: String(totalQty),
    crates: d.crates,
    boxes: d.boxes,
  }
}

function publicTripLine(l: MockTripLine): TripLine {
  return {
    id: l.id,
    storeCode: l.storeCode,
    nameEn: l.nameEn,
    nameHi: l.nameHi,
    grade: l.grade,
    qty: l.qty,
    verifiedAt: l.verifiedAt ?? null,
    verifiedById: l.verifiedById ?? null,
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures — day close (B5)                                          */
/* ------------------------------------------------------------------ */

const closedDays = new Set<string>()

/** Confirm-style mutations are blocked with 409 once a day is closed. */
function assertDayOpen(date: string): void {
  if (closedDays.has(date)) {
    throw new ApiError(409, 'CONFLICT', `${date} is closed — reopen the day before making changes.`)
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures — RTV lines & loss (B5)                                   */
/* ------------------------------------------------------------------ */
/* One billing-rate table drives everything: RTV lossValue, the loss
 * report roll-up and invoice line rates all reconcile arithmetically. */

/** ₹ per base UOM for grade A; grade B bills at half the A rate. */
const billingRateA: Record<string, number> = {
  itm_apple: 120, itm_beans: 60, itm_okra: 45, itm_tomato: 28,
  itm_onion: 22, itm_potato: 18, itm_coriander: 8, itm_watermelon: 30,
}

function billingRate(itemId: string, grade: string): number {
  const base = billingRateA[itemId] ?? 20
  return grade === 'B' ? base / 2 : base
}

interface MockRtvLine {
  id: string
  dispatchId: string
  itemId: string
  type: RtvLineType
  reasonCode: string
  qty: number
  nameEn: string
  grade: string
  storeCode: string
  reinspected: boolean
  goodQty: number | null
  wasteQty: number | null
  videoMediaId: string | null
}

/* Returns against the confirmed trip dsp_7001: one line of each type,
 * the damaged one already re-inspected (with its waste video). */
const rtvLines: MockRtvLine[] = [
  {
    id: 'rtv_1', dispatchId: 'dsp_7001', itemId: 'itm_apple',
    type: 'not_sent', reasonCode: 'short_pack', qty: 4,
    nameEn: 'Apple Shimla', grade: 'A', storeCode: 'FC-BLR-MIN-11',
    reinspected: false, goodQty: null, wasteQty: null, videoMediaId: null,
  },
  {
    id: 'rtv_2', dispatchId: 'dsp_7001', itemId: 'itm_beans',
    type: 'damaged', reasonCode: 'crushed_in_transit', qty: 2,
    nameEn: 'Beans French', grade: 'B', storeCode: 'FC-BLR-MIN-11',
    reinspected: true, goodQty: 1.5, wasteQty: 0.5, videoMediaId: 'med_rtv_204',
  },
  {
    id: 'rtv_3', dispatchId: 'dsp_7001', itemId: 'itm_apple',
    type: 'gate_rejected', reasonCode: 'quality_reject', qty: 3,
    nameEn: 'Apple Shimla', grade: 'A', storeCode: 'FC-BLR-MIN-11',
    reinspected: false, goodQty: null, wasteQty: null, videoMediaId: null,
  },
]

function rtvLossValue(l: MockRtvLine): number {
  return round2(l.qty * billingRate(l.itemId, l.grade))
}

function publicRtvLine(l: MockRtvLine): RtvLine {
  return {
    id: l.id,
    type: l.type,
    reasonCode: l.reasonCode,
    qty: String(l.qty),
    nameEn: l.nameEn,
    grade: l.grade,
    storeCode: l.storeCode,
    lossValue: money(rtvLossValue(l)),
    reinspected: l.reinspected,
  }
}

function channelCodeForStore(storeCode: string): string {
  const store = stores.find((s) => s.storeCode === storeCode)
  const channel = store ? channels.find((c) => c.id === store.channelId) : undefined
  return channel?.code ?? 'UNK'
}

/** Loss report = the date's RTV lines rolled up per channel. */
function lossChannels(date: string): LossChannel[] {
  const dispatchIds = new Set(
    dispatches.filter((d) => d.fulfilmentDate === date).map((d) => d.id),
  )
  const byChannel = new Map<string, { damage: number; notSent: number }>()
  for (const line of rtvLines) {
    if (!dispatchIds.has(line.dispatchId)) continue
    const code = channelCodeForStore(line.storeCode)
    const agg = byChannel.get(code) ?? { damage: 0, notSent: 0 }
    if (line.type === 'not_sent') agg.notSent += rtvLossValue(line)
    else agg.damage += rtvLossValue(line)
    byChannel.set(code, agg)
  }
  return [...byChannel.entries()].map(([channel, agg]) => ({
    channel,
    damageLoss: money(agg.damage),
    notSentValue: money(agg.notSent),
  }))
}

/* ------------------------------------------------------------------ */
/* Fixtures — POs & invoices (B5)                                     */
/* ------------------------------------------------------------------ */

interface MockPo extends PoSummary {
  date: string
}

const pos: MockPo[] = [
  { id: 'po_9001', date: TODAY, storeCode: 'FC-BLR-MIN-11', channel: 'FLP', lines: 2 },
  { id: 'po_9002', date: TODAY, storeCode: 'BLR-KOR-01', channel: 'BLK', lines: 3 },
]

function publicPo(po: MockPo): PoSummary {
  return { id: po.id, storeCode: po.storeCode, channel: po.channel, lines: po.lines }
}

interface MockInvoiceLine {
  id: string
  itemId: string
  nameEn: string
  grade: string
  dispatchedQty: number
  notSentQty: number
  gateRejectedQty: number
  damagedQty: number
  billableQty: number
  overridden: boolean
  rate: number
  /** Unit the quantities and rate are in; absent falls back to kg. */
  uom?: string
}

interface MockInvoice {
  id: string
  poId: string
  date: string
  storeCode: string
  channel: string
  status: 'draft' | 'issued' | 'corrected'
  number: string | null
  correctedOfId?: string
  lines: MockInvoiceLine[]
}

/* The draft invoice mirrors dsp_7001's trip minus the RTV fixtures:
 * apple 40 − 4 not-sent − 3 gate-rejected = 33 billable at ₹120;
 * beans 18 − 2 damaged = 16 billable at ₹30 (grade B = half rate). */
const invoices: MockInvoice[] = [
  {
    id: 'inv_8001', poId: 'po_9001', date: TODAY,
    storeCode: 'FC-BLR-MIN-11', channel: 'FLP', status: 'draft', number: null,
    lines: [
      {
        id: 'invl_1', itemId: 'itm_apple', nameEn: 'Apple Shimla', grade: 'A',
        dispatchedQty: 40, notSentQty: 4, gateRejectedQty: 3, damagedQty: 0,
        billableQty: 33, overridden: false, rate: 120,
      },
      {
        id: 'invl_2', itemId: 'itm_beans', nameEn: 'Beans French', grade: 'B',
        dispatchedQty: 18, notSentQty: 0, gateRejectedQty: 0, damagedQty: 2,
        billableQty: 16, overridden: false, rate: 30,
      },
    ],
  },
]

/** FY numbering is permanent — the counter only ever moves forward. */
let invoiceNumberSeq = 7
function nextInvoiceNumber(): string {
  return `FY26-27/INV-${String(invoiceNumberSeq++).padStart(6, '0')}`
}

function invoiceLineAmount(l: MockInvoiceLine): number {
  return round2(l.billableQty * l.rate)
}

function invoiceGrandTotal(inv: MockInvoice): number {
  return round2(inv.lines.reduce((sum, l) => sum + invoiceLineAmount(l), 0))
}

function publicInvoiceLine(l: MockInvoiceLine): InvoiceLine {
  return {
    id: l.id,
    nameEn: l.nameEn,
    grade: l.grade,
    dispatchedQty: String(l.dispatchedQty),
    notSentQty: String(l.notSentQty),
    gateRejectedQty: String(l.gateRejectedQty),
    damagedQty: String(l.damagedQty),
    billableQty: String(l.billableQty),
    // The mock must carry a unit too. A mock that omits it teaches the UI that
    // invoice quantities are unitless — the exact assumption the billing fix
    // exists to remove.
    uom: l.uom ?? 'kg',
    overridden: l.overridden,
    rate: money(l.rate),
    amount: money(invoiceLineAmount(l)),
  }
}

function publicInvoiceSummary(inv: MockInvoice): InvoiceSummary {
  return {
    id: inv.id,
    number: inv.number,
    status: inv.status,
    channel: inv.channel,
    storeCode: inv.storeCode,
    date: inv.date,
    totals: { grandTotal: money(invoiceGrandTotal(inv)) },
  }
}

function publicInvoiceDetail(inv: MockInvoice): InvoiceDetail {
  return {
    id: inv.id,
    status: inv.status,
    date: inv.date,
    number: inv.number,
    storeCode: inv.storeCode,
    channel: inv.channel,
    totals: { grandTotal: money(invoiceGrandTotal(inv)) },
    lines: inv.lines.map(publicInvoiceLine),
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures — analytics (B6 reports)                                  */
/* ------------------------------------------------------------------ */
/* Wastage and sales rows are stored as (day, item, qty) and valued at
 * the same billing-rate table as RTV/invoices, so every ₹ figure in
 * the reports sums cleanly from its own rows. */

interface MockWastage {
  day: string
  itemId: string
  source: WastageSource
  qty: number
}

/* Seven days of mixed-source wastage ending today. */
const wastageSeed: [number, string, WastageSource, number][] = [
  [-6, 'itm_tomato', 'grading', 14],
  [-6, 'itm_apple', 'packing', 3],
  [-6, 'itm_okra', 'rtv', 2],
  [-5, 'itm_onion', 'grading', 8],
  [-5, 'itm_beans', 'rtv', 1.5],
  [-4, 'itm_tomato', 'grading', 11],
  [-4, 'itm_potato', 'packing', 5],
  [-4, 'itm_apple', 'rtv', 4],
  [-3, 'itm_coriander', 'grading', 30],
  [-3, 'itm_tomato', 'packing', 6],
  [-2, 'itm_apple', 'grading', 5],
  [-2, 'itm_okra', 'packing', 3],
  [-2, 'itm_onion', 'rtv', 6],
  [-1, 'itm_beans', 'grading', 4],
  [-1, 'itm_tomato', 'rtv', 9],
  [0, 'itm_tomato', 'grading', 12],
  [0, 'itm_beans', 'packing', 2],
  [0, 'itm_apple', 'rtv', 7],
]

const wastageRows: MockWastage[] = wastageSeed.map(([offset, itemId, source, qty]) => ({
  day: isoDateLocal(offset),
  itemId,
  source,
  qty,
}))

function publicWastageRow(w: MockWastage): WastageRow {
  const item = items.find((it) => it.id === w.itemId)
  return {
    day: w.day,
    itemId: w.itemId,
    nameEn: item?.nameEn ?? w.itemId,
    nameHi: item?.nameHi ?? '',
    source: w.source,
    qty: String(w.qty),
    value: money(w.qty * (billingRateA[w.itemId] ?? 20)),
    // Wastage as a % of a nominal throughput of 200 kg/item for the demo.
    pctOfThroughput: String(round2((w.qty / 200) * 100)),
  }
}

interface MockSale {
  day: string
  channel: string
  itemId: string
  qty: number
}

/* Three days of sales across Blinkit and Flipkart Minutes. */
const salesSeed: [number, string, string, number][] = [
  [-2, 'BLK', 'itm_apple', 55],
  [-2, 'BLK', 'itm_tomato', 110],
  [-2, 'FLP', 'itm_apple', 38],
  [-2, 'FLP', 'itm_potato', 62],
  [-1, 'BLK', 'itm_onion', 85],
  [-1, 'BLK', 'itm_okra', 22],
  [-1, 'FLP', 'itm_tomato', 74],
  [0, 'BLK', 'itm_apple', 60],
  [0, 'BLK', 'itm_tomato', 120],
  [0, 'FLP', 'itm_apple', 40],
  [0, 'FLP', 'itm_beans', 18],
]

const salesRows: MockSale[] = salesSeed.map(([offset, channel, itemId, qty]) => ({
  day: isoDateLocal(offset),
  channel,
  itemId,
  qty,
}))

function publicSalesRow(s: MockSale): SalesRow {
  const item = items.find((it) => it.id === s.itemId)
  return {
    day: s.day,
    channel: s.channel,
    itemId: s.itemId,
    nameEn: item?.nameEn ?? s.itemId,
    qty: String(s.qty),
    value: money(s.qty * (billingRateA[s.itemId] ?? 20)),
  }
}

/** Store-level ordered vs delivered; fillPct derives from the pair. */
const fillRateByDate: Record<
  string,
  { channel: string; storeCode: string; ordered: number; delivered: number }[]
> = {
  [TODAY]: [
    { channel: 'BLK', storeCode: 'BLR-KOR-01', ordered: 270, delivered: 227 },
    { channel: 'BLK', storeCode: 'BLR-HSR-02', ordered: 25, delivered: 25 },
    { channel: 'FLP', storeCode: 'FC-BLR-MIN-11', ordered: 58, delivered: 49 },
    { channel: 'FLP', storeCode: 'FC-BLR-MIN-14', ordered: 40, delivered: 36 },
    { channel: 'ZPT', storeCode: 'ZS-101', ordered: 65, delivered: 65 },
  ],
}

function fillRateRows(date: string): FillRateRow[] {
  return (fillRateByDate[date] ?? []).map((r) => ({
    channel: r.channel,
    storeCode: r.storeCode,
    ordered: String(r.ordered),
    delivered: String(r.delivered),
    fillPct: r.ordered > 0 ? ((r.delivered / r.ordered) * 100).toFixed(1) : '0.0',
  }))
}

// Per-channel store performance over the trailing 30 days (FR-CHN-07). Ordered
// vs delivered totals per store; stores absent here (or newly created) report
// zeros with an em-dash fill%, matching the backend's divide-by-zero guard.
const storeReportByChannel: Record<
  string,
  Record<string, { ordered: number; delivered: number }>
> = {
  ch_blinkit: {
    'BLR-KOR-01': { ordered: 4820, delivered: 4610 },
    'BLR-HSR-02': { ordered: 1290, delivered: 1290 },
    'BLR-WHT-09': { ordered: 640, delivered: 588 },
  },
  ch_flipkart: {
    'FC-BLR-MIN-11': { ordered: 1740, delivered: 1520 },
    'FC-BLR-MIN-14': { ordered: 1180, delivered: 1092 },
  },
  ch_zepto: {
    'ZS-101': { ordered: 2010, delivered: 1985 },
    'ZS-118': { ordered: 970, delivered: 902 },
  },
  ch_swiggy: {
    'POD-BLR-21': { ordered: 1330, delivered: 1210 },
    'POD-BLR-29': { ordered: 410, delivered: 410 },
  },
}

function storeReportRows(channelId: string): StoreReportRow[] {
  const totals = storeReportByChannel[channelId] ?? {}
  return stores
    .filter((s) => s.channelId === channelId)
    .map((s) => {
      const t = totals[s.storeCode] ?? { ordered: 0, delivered: 0 }
      return {
        storeCode: s.storeCode,
        ordered: String(t.ordered),
        delivered: String(t.delivered),
        fillPct: t.ordered > 0 ? ((t.delivered / t.ordered) * 100).toFixed(1) : '—',
      }
    })
}

/* ------------------------------------------------------------------ */
/* Fixtures — users, roles & audit log (B6)                           */
/* ------------------------------------------------------------------ */

const MODULE_CODES = [
  'ITM', 'CHN', 'VND', 'IND', 'PUR', 'STK', 'GRD', 'CRT', 'PCK',
  'BAR', 'SEG', 'DSP', 'RTV', 'INV', 'ANL', 'USR', 'TEN', 'CRM',
]

const PERMISSION_LEVELS: RolePermissionLevel[] = ['none', 'read', 'write_own', 'write', 'full']

function allModulesAt(level: RolePermissionLevel): Record<string, RolePermissionLevel> {
  const out: Record<string, RolePermissionLevel> = {}
  for (const code of MODULE_CODES) out[code] = level
  return out
}

const roles: Role[] = [
  { id: 'rol_admin', name: 'Admin', isCore: true, permissions: allModulesAt('full') },
  {
    id: 'rol_supervisor', name: 'Supervisor', isCore: true,
    permissions: {
      ITM: 'read', CHN: 'read', IND: 'write', PUR: 'write', STK: 'write',
      GRD: 'write', CRT: 'write', PCK: 'write', BAR: 'write', SEG: 'write',
      DSP: 'write', RTV: 'write', ANL: 'read',
    },
  },
  {
    id: 'rol_packer', name: 'Packer', isCore: true,
    permissions: { STK: 'read', PCK: 'write_own', BAR: 'write_own' },
  },
  {
    id: 'rol_driver', name: 'Driver', isCore: true,
    permissions: { DSP: 'write_own', RTV: 'write_own' },
  },
  {
    id: 'rol_accountant', name: 'Accountant', isCore: false,
    permissions: { VND: 'write', INV: 'write', PUR: 'read', RTV: 'read', ANL: 'read' },
  },
]

interface MockUser {
  id: string
  name: string
  phone: string
  /** The primary role. */
  roleId: string
  /** Roles held beyond the primary (request #11); permissions are the union. */
  extraRoleIds?: string[]
  status: 'active' | 'deactivated'
  details: Record<string, string> | null
}

/** Which vendors supply which item (request #4). Seeded from purchase history. */
const itemVendors: { itemId: string; vendorId: string }[] = []

const appUsers: MockUser[] = [
  { id: 'usr_rajesh', name: 'Rajesh Sharma', phone: '98260 11001', roleId: 'rol_admin', status: 'active', details: { note: 'Owner' } },
  { id: 'usr_asha', name: 'Asha Verma', phone: '98260 22002', roleId: 'rol_supervisor', status: 'active', details: null },
  { id: 'usr_sunita', name: 'Sunita Devi', phone: '98260 33003', roleId: 'rol_packer', status: 'active', details: null },
  { id: 'usr_arun', name: 'Arun Patil', phone: '98453 22110', roleId: 'rol_driver', extraRoleIds: ['rol_packer'], status: 'active', details: { note: 'Drives KA01 AB 1234; packs mornings' } },
  { id: 'usr_mahesh', name: 'Mahesh Gupta', phone: '98260 55005', roleId: 'rol_packer', status: 'deactivated', details: { note: 'Left in June 2026' } },
]

function publicUser(u: MockUser): AppUser {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    roleId: u.roleId,
    roleName: roles.find((r) => r.id === u.roleId)?.name ?? u.roleId,
    // The primary is always a member of the set, matching the server.
    roles: [u.roleId, ...(u.extraRoleIds ?? [])]
      .filter((id, i, all) => all.indexOf(id) === i)
      .map((id) => ({ id, name: roles.find((r) => r.id === id)?.name ?? id })),
    status: u.status,
    details: u.details,
  }
}

/* ---- Tenant branding & config (M17 / TEN) ---- */
const tenantBranding: TenantBranding = {
  business_name: 'Nilgiri Fresh',
  legal_name: 'Nilgiri Fresh Fruits & Vegetables Pvt Ltd',
  gstin: '23ABCDE1234F1Z5',
  pan: 'ABCDE1234F',
  primary_color: '#0F6E56',
  logo_asset_id: '',
  address_line1: '12, Mandi Complex, Adhartal',
  address_line2: 'Near Cold Storage Road',
  city: 'Jabalpur',
  state: 'Madhya Pradesh',
  state_code: '23',
  pincode: '482004',
  phone: '0761 400 1122',
  email: 'accounts@nilgirifresh.example',
  invoice_header: 'TAX INVOICE',
  invoice_footer: 'Goods once sold are subject to our returns policy.',
  invoice_terms: 'Payment due within 15 days of invoice date.',
  bank_name: 'HDFC Bank',
  bank_account_no: '50200012345678',
  bank_ifsc: 'HDFC0001234',
  bank_branch: 'Adhartal, Jabalpur',
  label_footer: 'Nilgiri Fresh · Packed for freshness',
}

const tenantConfig: TenantConfig = {
  wastage_window_days: 30,
  default_buffer_pct: '0',
  day_close_time: '22:00',
  invoice_series: '',
  purchase_formula: 'additive',
  enabled_channels: ['BLINKIT', 'FLIPKART'],
  rtv_window_days: 7,
}

const auditEntries: AuditEntry[] = [
  {
    id: 'aud_8', userName: 'Rajesh Sharma', action: 'role.create', entity: 'role', entityId: 'rol_accountant',
    before: null,
    after: { name: 'Accountant', permissions: { VND: 'write', INV: 'write', PUR: 'read', RTV: 'read', ANL: 'read' } },
    ts: `${isoDateLocal(-1)}T17:20:00.000+05:30`,
  },
  {
    id: 'aud_7', userName: 'Rajesh Sharma', action: 'user.deactivate', entity: 'user', entityId: 'usr_mahesh',
    before: { status: 'active' }, after: { status: 'deactivated' },
    ts: `${isoDateLocal(-2)}T18:05:00.000+05:30`,
  },
  {
    id: 'aud_6', userName: 'Asha Verma', action: 'user.update', entity: 'user', entityId: 'usr_arun',
    before: { details: null }, after: { details: { note: 'Drives KA01 AB 1234' } },
    ts: `${isoDateLocal(-3)}T11:40:00.000+05:30`,
  },
  {
    id: 'aud_5', userName: 'Rajesh Sharma', action: 'user.role_change', entity: 'user', entityId: 'usr_asha',
    before: { roleId: 'rol_packer', roleName: 'Packer' }, after: { roleId: 'rol_supervisor', roleName: 'Supervisor' },
    ts: `${isoDateLocal(-4)}T09:12:00.000+05:30`,
  },
  {
    id: 'aud_4', userName: 'Rajesh Sharma', action: 'user.create', entity: 'user', entityId: 'usr_mahesh',
    before: null, after: { name: 'Mahesh Gupta', phone: '98260 55005', roleId: 'rol_packer' },
    ts: `${isoDateLocal(-5)}T08:30:00.000+05:30`,
  },
  {
    id: 'aud_3', userName: 'Rajesh Sharma', action: 'user.create', entity: 'user', entityId: 'usr_sunita',
    before: null, after: { name: 'Sunita Devi', phone: '98260 33003', roleId: 'rol_packer' },
    ts: `${isoDateLocal(-5)}T08:25:00.000+05:30`,
  },
  {
    id: 'aud_2', userName: 'Rajesh Sharma', action: 'role.update', entity: 'role', entityId: 'rol_supervisor',
    before: { permissions: { ANL: 'none' } }, after: { permissions: { ANL: 'read' } },
    ts: `${isoDateLocal(-6)}T16:45:00.000+05:30`,
  },
  {
    id: 'aud_1', userName: 'Rajesh Sharma', action: 'user.create', entity: 'user', entityId: 'usr_asha',
    before: null, after: { name: 'Asha Verma', phone: '98260 22002', roleId: 'rol_packer' },
    ts: `${isoDateLocal(-6)}T10:00:00.000+05:30`,
  },
]

function pushAudit(action: string, entity: string, entityId: string, before: unknown, after: unknown): void {
  auditEntries.unshift({
    id: nextId('aud'),
    userName: 'Admin',
    action,
    entity,
    entityId,
    before,
    after,
    ts: new Date().toISOString(),
  })
}

/* ------------------------------------------------------------------ */
/* Fixtures — CRM contacts, notes & reminders (B6)                    */
/* ------------------------------------------------------------------ */

const CRM_ENTITY_TYPES: CrmEntityType[] = ['channel', 'store', 'vendor']

function parseEntityType(v: unknown): CrmEntityType | null {
  return CRM_ENTITY_TYPES.includes(v as CrmEntityType) ? (v as CrmEntityType) : null
}

const contacts: CrmContact[] = [
  {
    id: 'cnt_1', entityType: 'channel', entityId: 'ch_blinkit',
    name: 'Priya Nair', roleTitle: 'Category manager — F&V',
    phone: '98800 11223', email: 'priya.nair@blinkit.example',
    notes: 'Prefers WhatsApp before 11 am.',
  },
  {
    id: 'cnt_2', entityType: 'store', entityId: 'str_4',
    name: 'Vikram Rao', roleTitle: 'Store receiving lead',
    phone: '97411 88990', email: '',
    notes: 'Gate 2 receiving; strict about crate labels.',
  },
  {
    id: 'cnt_3', entityType: 'vendor', entityId: 'vnd_ramesh',
    name: 'Suresh Ramesh', roleTitle: 'Accounts',
    phone: '98860 11224', email: 'accounts@rameshsons.example',
    notes: '',
  },
]

const crmNotes: CrmNote[] = [
  {
    id: 'nte_4', entityType: 'channel', entityId: 'ch_blinkit',
    body: 'Blinkit confirmed the revised apple rate card kicks in from Monday — update channel prices before the next import.',
    authorName: 'Rajesh Sharma', createdAt: `${TODAY}T09:10:00.000+05:30`,
  },
  {
    id: 'nte_3', entityType: 'vendor', entityId: 'vnd_ramesh',
    body: 'Ramesh agreed to hold the tomato rate at ₹24 for this week against the GRN-1103 correction.',
    authorName: 'Asha Verma', createdAt: `${isoDateLocal(-1)}T18:30:00.000+05:30`,
  },
  {
    id: 'nte_2', entityType: 'store', entityId: 'str_4',
    body: 'Bellandur gate rejected two crates for missing labels — receiving lead wants printed store codes on every crate.',
    authorName: 'Arun Patil', createdAt: `${isoDateLocal(-2)}T20:15:00.000+05:30`,
  },
  {
    id: 'nte_1', entityType: 'vendor', entityId: 'vnd_greenvalley',
    body: 'Mango season advance paid; first lots expected in two weeks.',
    authorName: 'Rajesh Sharma', createdAt: `${isoDateLocal(-4)}T12:00:00.000+05:30`,
  },
]

interface MockReminder {
  id: string
  entityType: CrmEntityType
  entityId: string
  title: string
  dueAt: string
  assigneeId: string
  status: 'open' | 'done'
}

const reminders: MockReminder[] = [
  {
    id: 'rem_1', entityType: 'vendor', entityId: 'vnd_ramesh',
    title: 'Settle June rate-correction credit',
    dueAt: `${isoDateLocal(-1)}T10:00:00.000+05:30`, // always overdue in the demo
    assigneeId: 'usr_rajesh', status: 'open',
  },
  {
    id: 'rem_2', entityType: 'channel', entityId: 'ch_flipkart',
    title: 'Renew Minutes rate card for August',
    dueAt: `${isoDateLocal(2)}T15:00:00.000+05:30`,
    assigneeId: 'usr_asha', status: 'open',
  },
  {
    id: 'rem_3', entityType: 'store', entityId: 'str_1',
    title: 'Drop crate-label samples at Koramangala',
    dueAt: `${isoDateLocal(1)}T09:00:00.000+05:30`,
    assigneeId: 'usr_arun', status: 'done',
  },
]

function publicReminder(r: MockReminder): CrmReminder {
  const due = new Date(r.dueAt).getTime()
  return {
    id: r.id,
    entityType: r.entityType,
    entityId: r.entityId,
    title: r.title,
    dueAt: r.dueAt,
    assigneeName: appUsers.find((u) => u.id === r.assigneeId)?.name ?? '—',
    status: r.status,
    overdue: r.status === 'open' && Number.isFinite(due) && due < Date.now(),
  }
}

/* ------------------------------------------------------------------ */
/* Router                                                             */
/* ------------------------------------------------------------------ */

/** One priced marketplace SKU for the mock Pricing screen. Mirrors prc.row. */
interface MockPricingRow {
  linkId: string
  itemId: string
  productCode: string
  channelCode: string
  nameEn: string
  channel: string
  category: string
  baseUom: string
  isRecipe?: boolean
  basePrice: string | null
  packQty: string | null
  gradingPct: string
  gradingMode: 'pct' | 'inr'
  vendorMargin: string
  vendorMarginMode: 'pct' | 'inr'
  packagingCost: string
  labourCost: string
  transitCost: string
  finalLp: string | null
  steps: { label: string; value: string }[]
}

/** Landed price: base × pack, + grading, + margin, + flat costs. Mirrors landed.go. */
function recomputeFinalLp(r: MockPricingRow): string | null {
  if (r.basePrice === null || r.packQty === null) return null
  const base = Number(r.basePrice)
  const pack = Number(r.packQty)
  if (!(pack > 0) || Number.isNaN(base)) return null
  let v = base * pack
  const g = Number(r.gradingPct)
  if (g > 0) v = r.gradingMode === 'inr' ? v + g : v * (1 + g / 100)
  const m = Number(r.vendorMargin)
  if (m > 0) v = r.vendorMarginMode === 'inr' ? v + m : v * (1 + m / 100)
  v += Number(r.packagingCost) + Number(r.labourCost) + Number(r.transitCost)
  return v.toFixed(2)
}

const pricingRows: MockPricingRow[] = (() => {
  const rows: MockPricingRow[] = [
    {
      linkId: 'pl-1', itemId: 'i-1', productCode: 'TOM', channelCode: 'BLK-TOM',
      nameEn: 'Tomato', channel: 'Blinkit', category: 'Vegetable', baseUom: 'kg',
      basePrice: '18', packQty: '0.5', gradingPct: '10', gradingMode: 'pct',
      vendorMargin: '12', vendorMarginMode: 'pct', packagingCost: '2', labourCost: '1',
      transitCost: '0.5', finalLp: null, steps: [],
    },
    {
      linkId: 'pl-2', itemId: 'i-5', productCode: 'AVO', channelCode: 'FLP-AVO',
      nameEn: 'Avocado', channel: 'Flipkart', category: 'Fruit', baseUom: 'piece',
      basePrice: '32', packQty: '1', gradingPct: '0', gradingMode: 'pct',
      vendorMargin: '15', vendorMarginMode: 'pct', packagingCost: '3', labourCost: '1.5',
      transitCost: '1', finalLp: null, steps: [],
    },
    {
      linkId: 'pl-3', itemId: 'i-3', productCode: 'POT', channelCode: 'BLK-POT',
      nameEn: 'Potato', channel: 'Blinkit', category: 'Vegetable', baseUom: 'kg',
      basePrice: null, packQty: '1', gradingPct: '0', gradingMode: 'pct',
      vendorMargin: '10', vendorMarginMode: 'pct', packagingCost: '2', labourCost: '1',
      transitCost: '0.5', finalLp: null, steps: [],
    },
    {
      // A Cut & Process basket. Its base price is the summed cost of its
      // components (e.g. tomato 0.5 kg × 18 + avocado 1 × 32 = 41), so it prices
      // from the produce inside rather than a purchase rate of its own.
      linkId: 'pl-4', itemId: 'i-basket', productCode: 'PBSKT', channelCode: 'BLK-PB',
      nameEn: 'Pooja Basket', channel: 'Blinkit', category: 'Basket', baseUom: 'piece',
      isRecipe: true, basePrice: '41', packQty: '1', gradingPct: '0', gradingMode: 'pct',
      vendorMargin: '15', vendorMarginMode: 'pct', packagingCost: '5', labourCost: '3',
      transitCost: '1', finalLp: null, steps: [],
    },
  ]
  for (const r of rows) r.finalLp = recomputeFinalLp(r)
  return rows
})()

/** A Cut & Process basket recipe for the mock. */
interface MockRecipe {
  itemId: string
  productCode: string
  nameEn: string
  baseUom: string
  status: string
  components: { componentItemId: string; nameEn: string; baseUom: string; qty: string; uom: string }[]
  channels: { linkId: string; channelId: string; channelName: string; channelCode: string }[]
}

/** Turn a channelLinks payload into recipe channel rows, resolving names. */
function buildRecipeChannels(raw: unknown): MockRecipe['channels'] {
  return (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [])
    .filter((l) => str(l.channelId) && str(l.channelCode).trim() !== '')
    .map((l) => ({
      linkId: 'rl-' + Math.random().toString(36).slice(2, 8),
      channelId: str(l.channelId),
      channelName: channels.find((c) => c.id === str(l.channelId))?.name ?? '',
      channelCode: str(l.channelCode).trim(),
    }))
}

const mockRecipes: MockRecipe[] = []

/** Sample dispatch-report rows for the Transport screen (mock demo). Dispatched
 *  and shortage are entered by hand, so they start blank. */
const dispatchReportRows = [
  { storeId: 'st-1', itemId: 'i-1', storeCode: 'ST-01', itemName: 'Tomato', category: 'Vegetable', channel: 'Blinkit', baseUom: 'kg', ordered: '40', dispatched: '', shortage: '' },
  { storeId: 'st-1', itemId: 'i-2', storeCode: 'ST-01', itemName: 'Onion', category: 'Vegetable', channel: 'Blinkit', baseUom: 'kg', ordered: '25', dispatched: '', shortage: '' },
  { storeId: 'st-2', itemId: 'i-5', storeCode: 'ST-02', itemName: 'Avocado', category: 'Fruit', channel: 'Flipkart Minutes', baseUom: 'piece', ordered: '60', dispatched: '', shortage: '' },
  { storeId: 'st-2', itemId: 'i-3', storeCode: 'ST-02', itemName: 'Potato', category: 'Vegetable', channel: 'Flipkart Minutes', baseUom: 'kg', ordered: '50', dispatched: '', shortage: '' },
]

// A sample GRN reconciliation, computed from a real Blinkit GRN so the demo
// shows the report without a live backend (the upload cannot be parsed in the
// browser). Against the real API the endpoint reconciles the uploaded file.
const reconcileFixture = {"totals":{"ordered":486,"accepted":428,"unfulfilled":58,"returned":0,"fillRate":88.07,"revenue":16878,"cost":4502,"profit":12376,"gmvLoss":2593},"byCategory":[{"label":"Cut Fruit","ordered":33,"accepted":33,"returned":0,"revenue":1914,"cost":1518,"profit":396,"gmvLoss":0},{"label":"Cut Vegetable","ordered":95,"accepted":80,"returned":0,"revenue":3000,"cost":2264,"profit":736,"gmvLoss":1470},{"label":"Unmatched","ordered":311,"accepted":279,"returned":0,"revenue":10920,"cost":0,"profit":10920,"gmvLoss":804},{"label":"Sprouts","ordered":47,"accepted":36,"returned":0,"revenue":1044,"cost":720,"profit":324,"gmvLoss":319}],"items":[{"code":"10098529","itemName":"Carrot Cut 250g","category":"Cut Vegetable","ordered":24,"sent":24,"accepted":24,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":20,"revenue":480,"cost":360,"profit":120,"gmvLoss":0,"matched":true},{"code":"10013374","itemName":"Pumpkin (Cut)(Pack) (250 g)","category":"","ordered":54,"sent":54,"accepted":54,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":25,"revenue":1350,"cost":0,"profit":1350,"gmvLoss":0,"matched":false},{"code":"10013485","itemName":"Pomegranate Peeled(Pack) (100 g)","category":"","ordered":9,"sent":9,"accepted":9,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":47,"revenue":423,"cost":0,"profit":423,"gmvLoss":0,"matched":false},{"code":"10098524","itemName":"French Beans Cut(Pack) (250 g)","category":"","ordered":16,"sent":16,"accepted":16,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":39,"revenue":624,"cost":0,"profit":624,"gmvLoss":0,"matched":false},{"code":"10002262","itemName":"Mixed Sprouts 200g","category":"Sprouts","ordered":47,"sent":36,"accepted":36,"unfulfilled":11,"returned":0,"fillRate":76.6,"landingRate":29,"revenue":1044,"cost":720,"profit":324,"gmvLoss":319,"matched":true},{"code":"10123183","itemName":"Brown Coconut Chunks(Punnet) (100 g)","category":"","ordered":34,"sent":34,"accepted":34,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":41,"revenue":1394,"cost":0,"profit":1394,"gmvLoss":0,"matched":false},{"code":"10013428","itemName":"Broccoli Florets 200g","category":"Cut Vegetable","ordered":15,"sent":0,"accepted":0,"unfulfilled":15,"returned":0,"fillRate":0,"landingRate":0,"revenue":0,"cost":0,"profit":0,"gmvLoss":1470,"matched":true},{"code":"10123151","itemName":"Chinese Fried Rice/Noodles Veggie Mix(Punnet) (200 g)","category":"","ordered":4,"sent":4,"accepted":4,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":42,"revenue":168,"cost":0,"profit":168,"gmvLoss":0,"matched":false},{"code":"10002287","itemName":"Sweet Corn - Packet(Pack) (180 g - 200 g)","category":"","ordered":34,"sent":34,"accepted":34,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":34,"revenue":1156,"cost":0,"profit":1156,"gmvLoss":0,"matched":false},{"code":"10080080","itemName":"Brown Chana Sprouts(Packet) (1 unit (150 - 160 g))","category":"","ordered":13,"sent":13,"accepted":13,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":24,"revenue":312,"cost":0,"profit":312,"gmvLoss":0,"matched":false},{"code":"10080081","itemName":"Green Moong Sprouts(Pack) (1 unit (150 - 160 g))","category":"","ordered":17,"sent":0,"accepted":0,"unfulfilled":17,"returned":0,"fillRate":0,"landingRate":0,"revenue":0,"cost":0,"profit":0,"gmvLoss":459,"matched":false},{"code":"10013784","itemName":"Drumstick Cut(Pack) (125 g)","category":"","ordered":19,"sent":19,"accepted":19,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":27,"revenue":513,"cost":0,"profit":513,"gmvLoss":0,"matched":false},{"code":"10315337","itemName":"Green Capsicum Cut(Punnet) (200 g)","category":"","ordered":4,"sent":4,"accepted":4,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":33,"revenue":132,"cost":0,"profit":132,"gmvLoss":0,"matched":false},{"code":"10013366","itemName":"Pulao Veggie Mix(Pack) (250 g)","category":"","ordered":11,"sent":11,"accepted":11,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":51,"revenue":561,"cost":0,"profit":561,"gmvLoss":0,"matched":false},{"code":"10125442","itemName":"Peeled Garlic 100g","category":"Cut Vegetable","ordered":56,"sent":56,"accepted":56,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":45,"revenue":2520,"cost":1904,"profit":616,"gmvLoss":0,"matched":true},{"code":"10107483","itemName":"Pineapple Cut 200g","category":"Cut Fruit","ordered":33,"sent":33,"accepted":33,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":58,"revenue":1914,"cost":1518,"profit":396,"gmvLoss":0,"matched":true},{"code":"10013425","itemName":"Green Peas (Peeled)(Pack) (200 g)","category":"","ordered":23,"sent":23,"accepted":23,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":86,"revenue":1978,"cost":0,"profit":1978,"gmvLoss":0,"matched":false},{"code":"10120912","itemName":"Cauliflower Florets(Box) (200 g)","category":"","ordered":17,"sent":17,"accepted":17,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":46,"revenue":782,"cost":0,"profit":782,"gmvLoss":0,"matched":false},{"code":"10326535","itemName":"Delight Fruit Chaat Box(Punnet) (200 g)","category":"","ordered":9,"sent":9,"accepted":9,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":74,"revenue":666,"cost":0,"profit":666,"gmvLoss":0,"matched":false},{"code":"10315339","itemName":"Peeled Onion(Pouch) (500 g)","category":"","ordered":15,"sent":15,"accepted":15,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":37,"revenue":555,"cost":0,"profit":555,"gmvLoss":0,"matched":false},{"code":"10004028","itemName":"Lady Finger Diced(Pack) (200 g)","category":"","ordered":17,"sent":17,"accepted":17,"unfulfilled":0,"returned":0,"fillRate":100,"landingRate":18,"revenue":306,"cost":0,"profit":306,"gmvLoss":0,"matched":false},{"code":"10098526","itemName":"Bitter Gourd - Cut(Pack) (250 g)","category":"","ordered":15,"sent":0,"accepted":0,"unfulfilled":15,"returned":0,"fillRate":0,"landingRate":0,"revenue":0,"cost":0,"profit":0,"gmvLoss":345,"matched":false}]}

export async function handleMock(method: string, path: string, body?: unknown): Promise<unknown> {
  await delay()

  const url = new URL(path, 'http://mock.local')
  const seg = url.pathname.replace(/^\/api\/v1\//, '').split('/').filter(Boolean)
  const params = url.searchParams
  const b = (body ?? {}) as Record<string, unknown>

  /* ---- Pricing (base price + UoM override) ---- */
  if (seg[0] === 'pricing') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ rows: pricingRows })
    }
    if (seg.length === 2 && method === 'PUT') {
      const row = pricingRows.find((r) => r.linkId === seg[1])
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'no such marketplace SKU')
      if (b.basePrice !== undefined && str(b.basePrice)) row.basePrice = str(b.basePrice)
      if (b.baseUom !== undefined && str(b.baseUom)) row.baseUom = str(b.baseUom)
      if (b.packQty !== undefined && str(b.packQty)) row.packQty = str(b.packQty)
      row.gradingPct = str(b.gradingPct) || '0'
      row.gradingMode = str(b.gradingMode) === 'inr' ? 'inr' : 'pct'
      row.vendorMargin = str(b.vendorMargin) || '0'
      row.vendorMarginMode = str(b.vendorMarginMode) === 'inr' ? 'inr' : 'pct'
      row.packagingCost = str(b.packagingCost) || '0'
      row.labourCost = str(b.labourCost) || '0'
      row.transitCost = str(b.transitCost) || '0'
      row.finalLp = recomputeFinalLp(row)
      return { ok: true }
    }
    if (seg.length === 2 && method === 'DELETE') {
      const row = pricingRows.find((r) => r.linkId === seg[1])
      if (row) {
        row.gradingPct = '0'
        row.vendorMargin = '0'
        row.packagingCost = '0'
        row.labourCost = '0'
        row.transitCost = '0'
        row.finalLp = recomputeFinalLp(row)
      }
      return { ok: true }
    }
  }

  /* ---- Cut & Process recipes ---- */
  if (seg[0] === 'recipes') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ recipes: mockRecipes })
    }
    if (seg.length === 1 && method === 'POST') {
      const nameEn = str(b.nameEn)
      const productCode = str(b.productCode)
      if (!nameEn || !productCode) {
        throw new ApiError(400, 'VALIDATION', 'productCode and nameEn are required')
      }
      const comps = Array.isArray(b.components) ? (b.components as Record<string, unknown>[]) : []
      if (comps.length === 0) {
        throw new ApiError(400, 'VALIDATION', 'a recipe needs at least one component')
      }
      if (mockRecipes.some((r) => r.productCode === productCode)) {
        throw new ApiError(409, 'CONFLICT', `an item with product code ${productCode} already exists`)
      }
      const id = 'rec-' + Math.random().toString(36).slice(2, 8)
      mockRecipes.push({
        itemId: id,
        productCode,
        nameEn,
        baseUom: str(b.baseUom) || 'piece',
        status: 'active',
        components: comps.map((c) => {
          const it = items.find((x) => x.id === str(c.componentItemId))
          return {
            componentItemId: str(c.componentItemId),
            nameEn: it?.nameEn ?? 'Item',
            baseUom: it?.baseUom ?? 'kg',
            qty: str(c.qty),
            uom: str(c.uom),
          }
        }),
        channels: buildRecipeChannels(b.channelLinks),
      })
      // Register the basket as an item too, so mapping an incoming cut SKU to it
      // (quarantine resolve, which looks in `items`) can find it.
      items.push({
        id, productCode, nameEn, nameHi: str(b.nameHi), category: 'Basket',
        baseUom: str(b.baseUom) || 'piece', uomConversions: null, bufferPct: null,
        wastagePctOverride: null, wastagePctLearned: null, crateKg: null, catchWeight: false,
        nominalPackWeight: null, weightVariancePct: null, rateBandMin: null, rateBandMax: null,
        maxEntryQty: null, status: 'active', aliases: [], isRecipe: true,
      } as Item)
      return { id }
    }
    if (seg.length === 2 && method === 'PUT') {
      const r = mockRecipes.find((x) => x.itemId === seg[1])
      if (!r) throw new ApiError(404, 'NOT_FOUND', 'no such recipe')
      const comps = Array.isArray(b.components) ? (b.components as Record<string, unknown>[]) : []
      if (comps.length === 0) {
        throw new ApiError(400, 'VALIDATION', 'a recipe needs at least one component')
      }
      if (str(b.nameEn)) r.nameEn = str(b.nameEn)
      r.components = comps.map((c) => {
        const it = items.find((x) => x.id === str(c.componentItemId))
        return {
          componentItemId: str(c.componentItemId),
          nameEn: it?.nameEn ?? 'Item',
          baseUom: it?.baseUom ?? 'kg',
          qty: str(c.qty),
          uom: str(c.uom),
        }
      })
      if (b.channelLinks !== undefined) r.channels = buildRecipeChannels(b.channelLinks)
      return { ok: true }
    }
    if (seg.length === 2 && method === 'DELETE') {
      const r = mockRecipes.find((x) => x.itemId === seg[1])
      if (r) r.status = 'inactive'
      return { ok: true }
    }
  }

  /* ---- Reports: GRN reconciliation ---- */
  if (seg[0] === 'reports' && seg[1] === 'reconcile' && method === 'POST') {
    return clone(reconcileFixture)
  }

  /* ---- Transport / dispatch report ---- */
  if (seg[0] === 'dispatches' && seg[1] === 'report' && method === 'GET') {
    const cat = params.get('category')
    const chan = params.get('channel')
    const sortBy = params.get('sort')
    let rows = dispatchReportRows.slice()
    if (cat) rows = rows.filter((r) => r.category === cat)
    if (chan) rows = rows.filter((r) => r.channel === chan)
    if (sortBy === 'az') rows = [...rows].sort((a, b) => a.itemName.localeCompare(b.itemName))
    else if (sortBy === 'qty') rows = [...rows].sort((a, b) => Number(b.dispatched) - Number(a.dispatched))
    else if (sortBy === 'category')
      rows = [...rows].sort((a, b) => a.category.localeCompare(b.category) || a.itemName.localeCompare(b.itemName))
    return clone({ rows })
  }
  if (seg[0] === 'dispatches' && seg[1] === 'report' && seg[2] === 'entry' && method === 'POST') {
    const row = dispatchReportRows.find((r) => r.storeId === str(b.storeId) && r.itemId === str(b.itemId))
    if (row) {
      row.dispatched = str(b.dispatched)
      row.shortage = str(b.shortage)
    }
    return { ok: true }
  }

  /* ---- Channels ---- */
  if (seg[0] === 'channels') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ channels })
    }
    // Create a channel (FR-CHN-02). A brand-new channel is empty, so it is
    // deletable until it gains stores or transactional history (FR-CHN-06).
    if (seg.length === 1 && method === 'POST') {
      const name = str(b.name)
      const code = str(b.code)
      if (!name || !code) {
        throw new ApiError(400, 'VALIDATION', 'Name and code are required')
      }
      if (channels.some((c) => c.code.toLowerCase() === code.toLowerCase())) {
        throw new ApiError(409, 'CONFLICT', `A channel with code ${code} already exists`)
      }
      const channel: Channel = {
        id: nextId('ch'),
        name,
        code,
        idScheme: str(b.idScheme) === 'ean' ? 'ean' : 'own',
        adapterKey: 'generic_xlsx',
        activeFormatVersion: null,
        status: 'active',
      }
      channels.push(channel)
      return { id: channel.id }
    }
    const channel = channels.find((c) => c.id === seg[1])
    if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Channel not found')

    if (seg[2] === 'stores' && method === 'GET') {
      return clone({ stores: stores.filter((s) => s.channelId === channel.id) })
    }
    if (seg[2] === 'stores' && method === 'POST') {
      const storeCode = str(b.storeCode)
      const name = str(b.name)
      if (!storeCode || !name) {
        throw new ApiError(400, 'VALIDATION', 'Store code and name are required')
      }
      if (stores.some((s) => s.channelId === channel.id && s.storeCode.toLowerCase() === storeCode.toLowerCase())) {
        throw new ApiError(409, 'CONFLICT', `Store code ${storeCode} already exists on ${channel.name}`)
      }
      const store: ChannelStore = {
        id: nextId('str'),
        channelId: channel.id,
        storeCode,
        name,
        city: str(b.city),
        address: str(b.address),
        autoCreated: false,
        status: 'active',
      }
      stores.push(store)
      return { id: store.id }
    }
    // Edit store details and/or flip active status (FR-CHN-03). Deactivation
    // is a reversible soft state — the row and its history are never removed.
    if (seg[2] === 'stores' && seg[3] && method === 'PATCH') {
      const store = stores.find((s) => s.id === seg[3] && s.channelId === channel.id)
      if (!store) throw new ApiError(404, 'NOT_FOUND', 'Store not found')
      if ('name' in b) store.name = str(b.name)
      if ('city' in b) store.city = str(b.city)
      if ('address' in b) store.address = str(b.address)
      if ('status' in b) {
        const next = str(b.status)
        if (next !== 'active' && next !== 'inactive') {
          throw new ApiError(400, 'VALIDATION', 'Status must be active or inactive')
        }
        store.status = next
      }
      return { ok: true }
    }
    // Guarded hard-delete of a store (FR-CHN-06). Seeded stores stand in for
    // records with order history and are blocked with the same 409 as the
    // backend; session-created stores delete cleanly. Deactivation (PATCH) is
    // the alternative for in-use stores.
    if (seg[2] === 'stores' && seg[3] && method === 'DELETE') {
      const store = stores.find((s) => s.id === seg[3] && s.channelId === channel.id)
      if (!store) throw new ApiError(404, 'NOT_FOUND', 'Store not found')
      if (seededStoreIds.has(store.id)) {
        throw new ApiError(
          409,
          'CONFLICT',
          `Store ${store.storeCode} has purchase/dispatch/invoice history and can't be deleted — deactivate it instead.`,
        )
      }
      stores.splice(stores.indexOf(store), 1)
      return { ok: true }
    }
    // Per-store performance over the trailing 30 days (FR-CHN-07).
    if (seg[2] === 'store-report' && method === 'GET') {
      return clone({ rows: storeReportRows(channel.id) })
    }
    // Reversible enable/disable (FR-TEN-04). A disabled channel stops accepting
    // imports (server-enforced) while its stores and history stay intact.
    if (seg.length === 2 && method === 'PATCH') {
      if ('name' in b) channel.name = str(b.name)
      if ('status' in b) {
        const next = str(b.status)
        if (next !== 'active' && next !== 'inactive') {
          throw new ApiError(400, 'VALIDATION', 'Status must be active or inactive')
        }
        channel.status = next
      }
      return { ok: true }
    }
    // Guarded hard-delete of a channel (FR-CHN-06). Seeded channels carry
    // stores + history and are always blocked; a session-created empty channel
    // deletes cleanly.
    if (seg.length === 2 && method === 'DELETE') {
      const inUse =
        seededChannelIds.has(channel.id) || stores.some((s) => s.channelId === channel.id)
      if (inUse) {
        throw new ApiError(
          409,
          'CONFLICT',
          `Channel ${channel.name} has stores and transactional history and can't be deleted.`,
        )
      }
      channels.splice(channels.indexOf(channel), 1)
      return { ok: true }
    }
  }

  /* ---- Items ---- */
  // GET /channel-links — every mapping with the unit it buys in, for the
  // Buying units screen. Kept in the demo because a nav tab that errors reads
  // as a broken product, and this one is now linked from Orders.
  if (seg[0] === 'channel-links' && method === 'GET') {
    const onlyUnset = params.get('unitSet') === '0'
    const list = links
      .filter((l) => (onlyUnset ? !l.purchaseUom : true))
      .map((l) => {
        const it = items.find((i) => i.id === l.itemId)
        const ch = channels.find((c) => c.id === l.channelId)
        return {
          linkId: l.id,
          itemId: l.itemId,
          nameEn: it?.nameEn ?? '—',
          productCode: it?.productCode ?? '—',
          baseUom: it?.baseUom ?? 'kg',
          itemStatus: it?.status ?? 'active',
          channel: ch?.code ?? '—',
          channelName: ch?.name ?? '—',
          channelCode: l.channelCode,
          purchaseUom: l.purchaseUom ?? '',
          packQty: l.packQty,
          upcomingRows: 0,
        }
      })
    return clone({ mappings: list })
  }

  if (seg[0] === 'items') {
    if (seg[1] === 'categories' && method === 'GET') {
      const cats = [...new Set(items.map((it) => it.category).filter(Boolean))].sort()
      return clone({ categories: cats })
    }
    if (seg.length === 1 && method === 'GET') {
      const q = (params.get('q') ?? '').trim().toLowerCase()
      const channelCode = (params.get('channel') ?? '').trim()
      let list = items
      if (q) {
        list = list.filter(
          (it) =>
            it.nameEn.toLowerCase().includes(q) ||
            it.nameHi.toLowerCase().includes(q) ||
            it.productCode.toLowerCase().includes(q) ||
            it.aliases.some((a) => a.toLowerCase().includes(q)),
        )
      }
      if (channelCode) {
        const ch = channels.find((c) => c.code === channelCode)
        list = ch ? list.filter((it) => links.some((l) => l.itemId === it.id && l.channelId === ch.id)) : []
      }
      // Vendor filter (FR-ITM-10): items purchased from the vendor in the
      // trailing 30 days.
      const vendorId = (params.get('vendor') ?? '').trim()
      if (vendorId) {
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
        const ids = new Set(
          stockIns.filter((s) => s.vendorId === vendorId && s.date >= cutoff).map((s) => s.itemId),
        )
        list = list.filter((it) => ids.has(it.id))
      }
      // Match GET /items: active-only unless includeInactive=1 is passed.
      if (params.get('includeInactive') !== '1') {
        list = list.filter((it) => it.status === 'active')
      }
      // Improvement #1: the list carries each item's channel mappings so a
      // duplicate is visible without opening it.
      return clone({
        items: list.map((it) => ({
          ...it,
          channels: links
            .filter((l) => l.itemId === it.id && l.status === 'active')
            .map((l) => ({
              channel: channels.find((c) => c.id === l.channelId)?.code ?? '—',
              channelCode: l.channelCode,
              channelName: l.channelName,
            })),
        })),
      })
    }

    if (seg.length === 1 && method === 'POST') {
      const productCode = str(b.productCode).toUpperCase()
      const nameEn = str(b.nameEn)
      if (!productCode || !nameEn) {
        throw new ApiError(400, 'VALIDATION', 'Product code and English name are required')
      }
      if (items.some((it) => it.productCode.toLowerCase() === productCode.toLowerCase())) {
        throw new ApiError(409, 'CONFLICT', `An item with product code ${productCode} already exists`)
      }
      // uom_conversions is the source of truth: honor an explicit map (new-item
      // form), else seed one from a compact crateKg; crate_kg mirrors the map's
      // crate factor (mirrors the backend's reconcileCrate).
      const bodyConv =
        b.uomConversions && typeof b.uomConversions === 'object'
          ? (b.uomConversions as Record<string, number>)
          : null
      const rawCrateKg = numStr(b.crateKg)
      const uomConversions =
        bodyConv && Object.keys(bodyConv).length > 0
          ? bodyConv
          : rawCrateKg !== null
            ? { crate: Number(rawCrateKg) }
            : null
      const crateKg = uomConversions && uomConversions.crate != null ? String(uomConversions.crate) : null
      const item: Item = {
        id: nextId('itm'),
        productCode,
        nameEn,
        nameHi: str(b.nameHi),
        category: str(b.category),
        baseUom: str(b.baseUom) || 'kg',
        uomConversions,
        bufferPct: numStr(b.bufferPct),
        wastagePctOverride: null,
        wastagePctLearned: null,
        crateKg,
        catchWeight: false,
        nominalPackWeight: null,
        weightVariancePct: null,
        rateBandMin: null,
        rateBandMax: null,
        maxEntryQty: null,
        status: 'active',
        aliases: parseAliases(b.aliases),
      }

      // The channel mappings come in with the item and are validated BEFORE it
      // is pushed, mirroring the server's single transaction: a code that
      // belongs to another product refuses the whole create rather than leaving
      // a half-mapped item behind.
      const rawLinks = Array.isArray(b.channelLinks) ? (b.channelLinks as Record<string, unknown>[]) : []
      const pending: MockLink[] = []
      for (const raw of rawLinks) {
        const channelId = str(raw.channelId)
        const channelCode = str(raw.channelCode)
        if (!channelId && !channelCode) continue
        const channel = channels.find((c) => c.id === channelId)
        if (!channel) throw new ApiError(400, 'VALIDATION', 'Unknown channel')
        if (!channelCode) throw new ApiError(400, 'VALIDATION', 'Channel SKU code is required')
        const sameCode = (l: MockLink) =>
          l.channelId === channelId && l.channelCode.toLowerCase() === channelCode.toLowerCase()
        // Two rows of THIS form naming the same code is a typo in the form, not
        // a collision with an existing product — saying "already linked to
        // another item" would send the operator hunting for an item that does
        // not exist.
        if (pending.some(sameCode)) {
          throw new ApiError(
            409,
            'CONFLICT',
            `${channelCode} on ${channel.name} is listed twice on this form`,
          )
        }
        const clash = links.find(sameCode)
        if (clash) {
          const owner = items.find((it) => it.id === clash.itemId)
          const ownerLabel = owner ? `${owner.nameEn} (${owner.productCode})` : 'another item'
          throw new ApiError(
            409,
            'CONFLICT',
            `${channelCode} on ${channel.name} is already linked to ${ownerLabel}`,
          )
        }
        pending.push({
          id: nextId('lnk'),
          itemId: item.id,
          channelId,
          channelCode,
          channelName: str(raw.channelName) || nameEn,
          packQty: numStr(raw.packQty),
          nominalPackWeight: numStr(raw.nominalPackWeight),
          weightVariancePct: numStr(raw.weightVariancePct),
          purchaseUom: str(raw.purchaseUom),
          channelPrice: null,
          qualitySpec: null,
          status: 'active',
        })
      }

      items.push(item)
      links.push(...pending)
      for (const l of pending) {
        itemAudit.push({
          id: nextId('iaud'), itemId: item.id, userName: 'Admin',
          action: 'item.channel_link_added', before: null,
          after: { channelCode: l.channelCode, channelName: l.channelName },
          ts: new Date().toISOString(),
        })
      }
      return { id: item.id, linkIds: pending.map((l) => l.id), rowsAdopted: 0 }
    }

    const item = items.find((it) => it.id === seg[1])
    if (!item) throw new ApiError(404, 'NOT_FOUND', 'Item not found')

    if (seg.length === 2 && method === 'PATCH') {
      // Snapshot the audited fields (FR-ITM-14) before applying the patch.
      const auditKeys = ['bufferPct', 'wastagePctOverride', 'uomConversions', 'crateKg'] as const
      const changedAudit = auditKeys.filter((k) => k in b)
      const auditBefore: Record<string, unknown> = {}
      for (const k of changedAudit) auditBefore[k] = clone(item[k])
      const textFields = ['nameEn', 'nameHi', 'category', 'baseUom', 'status'] as const
      for (const key of textFields) {
        const v = b[key]
        if (typeof v === 'string') item[key] = v.trim()
      }
      const numFields = [
        'bufferPct', 'wastagePctOverride', 'crateKg', 'nominalPackWeight',
        'weightVariancePct', 'rateBandMin', 'rateBandMax', 'maxEntryQty',
      ] as const
      for (const key of numFields) {
        if (key in b) item[key] = numStr(b[key])
      }
      if (typeof b.catchWeight === 'boolean') item.catchWeight = b.catchWeight
      if ('aliases' in b) item.aliases = parseAliases(b.aliases)
      if ('uomConversions' in b) {
        const c = b.uomConversions
        const conv =
          c && typeof c === 'object' && Object.keys(c as Record<string, unknown>).length > 0
            ? (c as Record<string, number>)
            : null
        item.uomConversions = conv
        // crate_kg mirrors the map's crate factor (source of truth is the map).
        item.crateKg = conv && conv.crate != null ? String(conv.crate) : null
      }
      if (changedAudit.length > 0) {
        const auditAfter: Record<string, unknown> = {}
        for (const k of changedAudit) auditAfter[k] = clone(item[k])
        itemAudit.push({
          id: nextId('iaud'), itemId: item.id, userName: 'Admin',
          action: 'item.updated', before: auditBefore, after: auditAfter,
          ts: new Date().toISOString(),
        })
      }
      return clone(item)
    }

    // Request #4: curate which vendors supply this item. The associations are
    // read back directly rather than inferred from the filtered vendor list —
    // an item with none falls back to the whole book, so the two lists can be
    // identical and length-comparison lies.
    if (seg[2] === 'vendors' && seg.length === 3 && method === 'GET') {
      const mine = itemVendors.filter((iv) => iv.itemId === item.id)
      return clone({
        vendors: mine.map((iv) => {
          const v = vendors.find((x) => x.id === iv.vendorId)
          return { vendorId: iv.vendorId, name: v?.name ?? iv.vendorId, status: v?.status ?? 'active' }
        }),
        allVendorsOffered: mine.length === 0,
      })
    }
    if (seg[2] === 'vendors' && method === 'POST') {
      const vendorId = str(b.vendorId)
      if (!vendors.some((v) => v.id === vendorId)) {
        throw new ApiError(400, 'VALIDATION', 'Unknown vendor')
      }
      if (!itemVendors.some((iv) => iv.itemId === item.id && iv.vendorId === vendorId)) {
        itemVendors.push({ itemId: item.id, vendorId })
      }
      return { ok: true }
    }
    if (seg[2] === 'vendors' && seg.length === 4 && method === 'DELETE') {
      const at = itemVendors.findIndex((iv) => iv.itemId === item.id && iv.vendorId === seg[3])
      if (at >= 0) itemVendors.splice(at, 1)
      return { ok: true }
    }

    if (seg[2] === 'channel-links' && method === 'GET') {
      return clone({ links: links.filter((l) => l.itemId === item.id).map(publicLink) })
    }

    if (seg[2] === 'audit' && method === 'GET') {
      const entries = itemAudit
        .filter((a) => a.itemId === item.id)
        .slice()
        .sort((x, y) => y.ts.localeCompare(x.ts))
        .map(({ itemId: _itemId, ...e }) => e)
      return clone({ entries })
    }

    // Rate-band suggestion (FR-ITM-16): min/max/count of trailing-30-day
    // purchase rates. Mirrors GET /items/{id}/rate-band-suggestion.
    if (seg[2] === 'rate-band-suggestion' && method === 'GET') {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      const rates = stockIns
        .filter((s) => s.itemId === item.id && s.date >= cutoff)
        .map((s) => Number(s.rate))
      if (rates.length === 0) {
        return clone({ min: null, max: null, count: 0 })
      }
      return clone({
        min: String(Math.min(...rates)),
        max: String(Math.max(...rates)),
        count: rates.length,
      })
    }

    // Item activity rollup (FR-ITM-11): trailing-N-day movement plus current
    // on-hand. Mirrors GET /items/{id}/activity?days=N. The mock scales the
    // 30-day base to the requested window; currentStock is not windowed.
    if (seg[2] === 'activity' && method === 'GET') {
      let days = Number(params.get('days') ?? '30')
      if (!Number.isFinite(days) || days < 1) days = 30
      if (days > 365) days = 365
      const base = itemActivity30[item.id] ?? {
        purchased: 0, packed: 0, dispatched: 0, wastage: 0, currentStock: 0,
      }
      const scale = (v: number) => String(Math.round((v * days) / 30))
      return clone({
        days,
        purchased: scale(base.purchased),
        packed: scale(base.packed),
        dispatched: scale(base.dispatched),
        wastage: scale(base.wastage),
        currentStock: String(base.currentStock),
      })
    }

    if (seg[2] === 'channel-links' && seg[3] && method === 'PATCH') {
      const link = links.find((l) => l.id === seg[3] && l.itemId === item.id)
      if (!link) throw new ApiError(404, 'NOT_FOUND', 'Mapping not found')
      const uom = str(b.purchaseUom)
      const pack = numStr(b.packQty)
      const buyUom = uom || item.baseUom
      // Same rule as the server: only a person knows how many pieces one
      // ordered pack is, and without it the quantity stays a weight.
      if (buyUom !== item.baseUom && pack === null) {
        throw new ApiError(400, 'VALIDATION',
          `buying this in ${buyUom} needs the pack size — enter how many ${buyUom} one ordered unit of ${link.channelCode} is`)
      }
      link.purchaseUom = uom
      link.packQty = pack
      itemAudit.push({
        id: nextId('iaud'), itemId: item.id, userName: 'Admin',
        action: 'item.channel_link_unit_changed', before: null,
        after: { channelCode: link.channelCode, purchaseUom: uom },
        ts: new Date().toISOString(),
      })
      return { ok: true, daysRebuilt: [], linesMoved: 0 }
    }

    if (seg[2] === 'channel-links' && seg[3] && method === 'DELETE') {
      const idx = links.findIndex((l) => l.id === seg[3] && l.itemId === item.id)
      if (idx === -1) throw new ApiError(404, 'NOT_FOUND', 'link not found on this item')
      const [removed] = links.splice(idx, 1)
      itemAudit.push({
        id: nextId('iaud'), itemId: item.id, userName: 'Admin',
        action: 'item.channel_link_removed', before: { channelCode: removed.channelCode },
        after: null, ts: new Date().toISOString(),
      })
      return { ok: true }
    }

    if (seg[2] === 'channel-links' && method === 'POST') {
      const channelId = str(b.channelId)
      const channel = channels.find((c) => c.id === channelId)
      if (!channel) throw new ApiError(400, 'VALIDATION', 'Unknown channel')
      const channelCode = str(b.channelCode)
      if (!channelCode) throw new ApiError(400, 'VALIDATION', 'Channel SKU code is required')
      const conflict = links.find(
        (l) => l.channelId === channelId && l.channelCode.toLowerCase() === channelCode.toLowerCase(),
      )
      if (conflict) {
        const owner = items.find((it) => it.id === conflict.itemId)
        const ownerLabel = owner ? `${owner.nameEn} (${owner.productCode})` : 'another item'
        throw new ApiError(409, 'CONFLICT', `${channelCode} on ${channel.name} is already linked to ${ownerLabel}`)
      }
      const link: MockLink = {
        id: nextId('lnk'),
        itemId: item.id,
        channelId,
        channelCode,
        channelName: str(b.channelName),
        packQty: numStr(b.packQty),
        nominalPackWeight: numStr(b.nominalPackWeight),
        weightVariancePct: numStr(b.weightVariancePct),
        purchaseUom: str(b.purchaseUom),
        channelPrice: numStr(b.channelPrice),
        qualitySpec: str(b.qualitySpec) || null,
        status: 'active',
      }
      links.push(link)
      itemAudit.push({
        id: nextId('iaud'), itemId: item.id, userName: 'Admin',
        action: 'item.channel_link_added', before: null,
        after: { channelCode: link.channelCode, channelName: link.channelName },
        ts: new Date().toISOString(),
      })
      return { id: link.id }
    }
  }

  /* ---- Vendors & khata ---- */
  // Request #6: the Admin's goods-in gate mismatch list. Mocked so the demo
  // build shows the page rather than a 404 — the gap that made the item
  // mapping grid look broken in the offline build.
  if (seg[0] === 'stock-ins' && seg[1] === 'gate-mismatches' && method === 'GET') {
    return clone({
      rows: [
        {
          stockInId: 'si_gate_1',
          fulfilmentDate: TODAY,
          nameEn: 'Tomato',
          vendorName: 'Rajesh Mandi Traders',
          recordedQty: '120',
          verifiedQty: '108',
          difference: '-12',
          buyerName: 'Asha Verma',
          gatedByName: 'Rajesh Sharma',
          gatedAt: `${TODAY}T05:40:00Z`,
          note: 'Two crates light; driver said the rest follows tomorrow.',
          hasProof: true,
          status: 'confirmed',
        },
      ],
      shortRows: 1,
      overRows: 0,
    })
  }

  if (seg[0] === 'vendors') {
    if (seg.length === 1 && method === 'GET') {
      // Request #4: at purchase, offer only this item's suppliers. An item with
      // nothing recorded falls through to the full book rather than showing an
      // empty list, matching the server.
      const forItem = params.get('itemId')
      if (forItem) {
        const supplierIds = itemVendors.filter((iv) => iv.itemId === forItem).map((iv) => iv.vendorId)
        if (supplierIds.length > 0) {
          return clone({ vendors: vendors.filter((v) => supplierIds.includes(v.id)) })
        }
      }
      return clone({ vendors })
    }

    if (seg.length === 1 && method === 'POST') {
      const name = str(b.name)
      const phone = str(b.phone)
      if (!name) throw new ApiError(400, 'VALIDATION', 'Vendor name is required')
      if (vendors.some((v) => v.name.toLowerCase() === name.toLowerCase() && v.phone === phone)) {
        throw new ApiError(409, 'CONFLICT', `Vendor ${name} with phone ${phone} already exists`)
      }
      const opening = Number(numStr(b.openingBalance) ?? '0')
      const vendor: Vendor = {
        id: nextId('vnd'),
        name,
        type: b.type === 'farm' ? 'farm' : 'mandi',
        phone,
        address: str(b.address),
        gstin: str(b.gstin),
        openingBalance: money(Number.isFinite(opening) ? opening : 0),
        status: 'active',
        balance: money(Number.isFinite(opening) ? opening : 0),
      }
      vendors.push(vendor)
      khata[vendor.id] = [
        {
          ts: new Date().toISOString(),
          type: 'opening_balance',
          delta: vendor.openingBalance,
          runningBalance: vendor.openingBalance,
          meta: null,
        },
      ]
      return { id: vendor.id }
    }

    const vendor = vendors.find((v) => v.id === seg[1])
    if (!vendor) throw new ApiError(404, 'NOT_FOUND', 'Vendor not found')

    // PATCH edits/deactivates (FR-VND-10): partial update, only sent fields
    // change; status is validated to {active,inactive}.
    if (seg.length === 2 && method === 'PATCH') {
      if ('status' in b && b.status !== 'active' && b.status !== 'inactive') {
        throw new ApiError(400, 'VALIDATION', 'status must be active or inactive')
      }
      if ('type' in b && b.type !== 'farm' && b.type !== 'mandi') {
        throw new ApiError(400, 'VALIDATION', 'type must be farm or mandi')
      }
      const textFields = ['name', 'phone', 'address', 'gstin', 'status'] as const
      for (const key of textFields) {
        if (key in b) vendor[key] = str(b[key])
      }
      if (b.type === 'farm' || b.type === 'mandi') vendor.type = b.type
      return { ok: true }
    }

    if (seg[2] === 'khata' && method === 'GET') {
      const from = params.get('from')
      const to = params.get('to')
      let entries = khata[vendor.id] ?? []
      if (from) entries = entries.filter((e) => e.ts.slice(0, 10) >= from)
      if (to) entries = entries.filter((e) => e.ts.slice(0, 10) <= to)
      return clone({ balance: vendor.balance, entries })
    }

    if (seg[2] === 'payments' && method === 'POST') {
      const amount = Number(b.amount)
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new ApiError(400, 'VALIDATION', 'Amount must be greater than zero')
      }
      const mode = b.mode === 'upi' || b.mode === 'bank' ? b.mode : 'cash'
      const meta: Record<string, string> = { mode }
      if (str(b.reference)) meta.reference = str(b.reference)
      if (str(b.note)) meta.note = str(b.note)
      const date = str(b.date)
      const ts = date ? `${date}T12:00:00.000+05:30` : new Date().toISOString()
      appendKhataEntry(vendor, { ts, type: 'vendor_payment', delta: -amount, meta })
      return { id: nextId('pay') }
    }

    if (seg[2] === 'adjustments' && method === 'POST') {
      const amount = Number(b.amount)
      const reason = str(b.reason)
      if (!reason) throw new ApiError(400, 'VALIDATION', 'A reason is required for adjustments')
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new ApiError(400, 'VALIDATION', 'Amount must be greater than zero')
      }
      const direction = b.direction === 'debit' ? 'debit' : 'credit'
      appendKhataEntry(vendor, {
        ts: new Date().toISOString(),
        type: 'khata_adjustment',
        delta: direction === 'debit' ? -amount : amount,
        meta: { direction, reason },
      })
      return { id: nextId('adj') }
    }
  }

  if (seg[0] === 'khata' && seg[1] === 'outstanding' && method === 'GET') {
    return clone({
      outstanding: vendors
        .filter((v) => Number(v.balance) !== 0)
        .map((v) => ({ vendorId: v.id, name: v.name, phone: v.phone, balance: v.balance })),
    })
  }

  /* ---- Order imports ---- */
  if (seg[0] === 'imports' && method === 'POST') {
    if (!(body instanceof FormData)) {
      throw new ApiError(400, 'VALIDATION', 'Expected a multipart upload')
    }
    const channelId = str(body.get('channelId'))
    const fulfilmentDate = str(body.get('fulfilmentDate'))
    const mode = str(body.get('mode'))
    const override = str(body.get('override')) === '1'
    const file = body.get('file')

    const channel = channels.find((c) => c.id === channelId)
    if (!channel) throw new ApiError(400, 'VALIDATION', 'Unknown channel')
    if (!fulfilmentDate) throw new ApiError(400, 'VALIDATION', 'Fulfilment date is required')
    if (!(file instanceof File)) throw new ApiError(400, 'VALIDATION', 'An order file (.xlsx) is required')

    const name = file.name.toLowerCase()
    if (!name.endsWith('.xlsx') && !name.endsWith('.xls')) {
      throw new ApiError(400, 'VALIDATION', 'Could not read the workbook — expected an .xlsx file')
    }
    // Demo hook: a filename containing "bad" simulates a structurally broken sheet.
    if (name.includes('bad')) {
      throw new ApiError(
        400,
        'VALIDATION',
        'Workbook is missing required columns: "SKU Code", "Qty". Export the order sheet from the channel portal without editing headers.',
      )
    }

    const existing = indents.find(
      (i) => i.channelCode === channel.code && i.fulfilmentDate === fulfilmentDate,
    )

    if (existing && !mode) {
      throw new ApiError(
        409,
        'CONFLICT',
        `${channel.name} already has an indent for ${fulfilmentDate}.`,
        { duplicate: true, choices: ['replace', 'merge', 'cancel'] },
      )
    }

    if (existing && mode === 'cancel') {
      return clone({ indentId: existing.id, summary: existing.summary })
    }

    if (existing && mode === 'merge') {
      existing.summary.rowsRead += 12
      existing.summary.matched += 12
      return clone({ indentId: existing.id, summary: existing.summary })
    }

    if (existing && mode === 'replace') {
      if (existing.purchasingStarted && !override) {
        throw new ApiError(
          409,
          'CONFLICT',
          `Purchasing has already started against the ${channel.name} indent for ${fulfilmentDate} — replacing it needs an admin override.`,
        )
      }
      // Drop the old indent and its quarantine rows.
      indents.splice(indents.indexOf(existing), 1)
      for (let i = quarantineRows.length - 1; i >= 0; i--) {
        if (quarantineRows[i]!.indentId === existing.id) quarantineRows.splice(i, 1)
      }
    }

    const indentId = nextId('ind')
    const summary = simulateImport(indentId, channel)
    indents.push({
      id: indentId,
      channelCode: channel.code,
      fulfilmentDate,
      source: 'xlsx upload',
      status: summary.quarantined > 0 ? 'needs_review' : 'imported',
      summary,
      createdAt: new Date().toISOString(),
      openQuarantine: summary.quarantined,
      purchasingStarted: false,
    })
    return clone({ indentId, summary })
  }

  /* ---- Indents & quarantine ---- */
  if (seg[0] === 'indents') {
    if (seg.length === 1 && method === 'GET') {
      const date = params.get('date') ?? TODAY
      return clone({
        indents: indents.filter((i) => i.fulfilmentDate === date).map(publicIndent),
      })
    }
    const indent = indents.find((i) => i.id === seg[1])
    if (!indent) throw new ApiError(404, 'NOT_FOUND', 'Indent not found')

    if (seg[2] === 'quarantine' && method === 'GET') {
      return clone({
        rows: quarantineRows.filter((r) => r.indentId === indent.id).map(publicQuarantineRow),
      })
    }
  }

  // GET /orders/mapping-grid — one row per product, one column per channel.
  // The demo build shipped without this, so the page that the Orders nav links
  // to rendered a 404 alert under the checked-in dev default (VITE_MOCK_AUTH=1).
  // Built from the same quarantine and link fixtures the other order screens
  // use, so the grid demonstrates the real shape: unmapped codes waiting on the
  // left, the channels they came from as columns.
  if (seg[0] === 'orders' && seg[1] === 'mapping-grid' && method === 'GET') {
    const date = params.get('date') ?? TODAY
    const dayIndents = indents.filter((i) => i.fulfilmentDate === date)
    const channelCodeOf = (indentId: string) =>
      indents.find((i) => i.id === indentId)?.channelCode ?? '—'

    const open = quarantineRows.filter(
      (r) => r.status === 'open' && dayIndents.some((i) => i.id === r.indentId),
    )
    const usedChannels = [...new Set(open.map((r) => channelCodeOf(r.indentId)))]

    return clone({
      date,
      channels: usedChannels.length > 0 ? usedChannels : channels.map((c) => c.code),
      // One row per unmapped code. The real server also pairs likely matches
      // ACROSS channels onto one row; the mock keeps them separate rather than
      // faking a pairing the demo data cannot honestly support.
      rows: open.map((r) => ({
        key: r.channelCode,
        kind: 'unmapped' as const,
        itemId: null,
        itemName: r.itemName,
        baseUom: r.uom,
        cells: {
          [channelCodeOf(r.indentId)]: [
            {
              channelCode: r.channelCode,
              quarantineRowId: r.id,
              itemName: r.itemName,
              qty: r.qty,
              uom: r.uom,
              rows: 1,
            },
          ],
        },
        suggestions: [],
        waitingRows: 1,
      })),
    })
  }

  if (seg[0] === 'quarantine' && seg[2] === 'resolve' && method === 'POST') {
    const row = quarantineRows.find((r) => r.id === seg[1])
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Quarantine row not found')
    if (row.status !== 'open') {
      throw new ApiError(409, 'CONFLICT', 'This row has already been resolved')
    }

    let itemId: string
    if (typeof b.itemId === 'string' && b.itemId) {
      const item = items.find((it) => it.id === b.itemId)
      if (!item) throw new ApiError(409, 'CONFLICT', 'The chosen item no longer exists')
      itemId = item.id
    } else if (b.newItem && typeof b.newItem === 'object') {
      const n = b.newItem as Record<string, unknown>
      const productCode = str(n.productCode).toUpperCase()
      const nameEn = str(n.nameEn)
      if (!productCode || !nameEn) {
        throw new ApiError(400, 'VALIDATION', 'Product code and English name are required')
      }
      if (items.some((it) => it.productCode.toLowerCase() === productCode.toLowerCase())) {
        throw new ApiError(409, 'CONFLICT', `An item with product code ${productCode} already exists`)
      }
      const item: Item = {
        id: nextId('itm'),
        productCode,
        nameEn,
        nameHi: str(n.nameHi),
        category: str(n.category),
        baseUom: row.uom || 'kg',
        uomConversions: null,
        bufferPct: null,
        wastagePctOverride: null,
        wastagePctLearned: null,
        crateKg: null,
        catchWeight: false,
        nominalPackWeight: null,
        weightVariancePct: null,
        rateBandMin: null,
        rateBandMax: null,
        maxEntryQty: null,
        status: 'active',
        aliases: [row.channelCode],
      }
      items.push(item)
      itemId = item.id
    } else {
      throw new ApiError(400, 'VALIDATION', 'Send either itemId or newItem')
    }

    // Close the row and fold its qty back into the day's requirement.
    row.status = 'resolved'
    const indent = indents.find((i) => i.id === row.indentId)
    if (indent) {
      indent.openQuarantine = Math.max(0, indent.openQuarantine - 1)
      indent.summary.matched += 1
      indent.summary.quarantined = Math.max(0, indent.summary.quarantined - 1)
      if (indent.openQuarantine === 0 && indent.status === 'needs_review') {
        indent.status = 'imported'
      }
      const reqs = requirementsByDate[indent.fulfilmentDate] ?? (requirementsByDate[indent.fulfilmentDate] = [])
      const qty = Number(row.qty) || 0
      const req = reqs.find((r) => r.itemId === itemId)
      if (req) {
        req.byChannel[indent.channelCode] = (req.byChannel[indent.channelCode] ?? 0) + qty
      } else {
        reqs.push({ itemId, byChannel: { [indent.channelCode]: qty } })
      }
    }
    return { itemId }
  }

  if (seg[0] === 'requirements' && method === 'GET') {
    const date = params.get('date') ?? TODAY
    // The store drill-down. Without this branch the block below answered
    // /requirements/lines with { items } and the page read `.lines.length` off
    // undefined — the drill-down has never opened in the offline demo.
    if (seg[1] === 'lines') {
      const itemFilter = params.get('itemId')
      const rows = requirementsByDate[date] ?? []
      const out: RequirementStoreLine[] = []
      for (const req of rows) {
        if (itemFilter && req.itemId !== itemFilter) continue
        const item = items.find((it) => it.id === req.itemId)
        if (!item) continue
        for (const [code, qty] of Object.entries(req.byChannel)) {
          const ch = channels.find((c) => c.code.startsWith(code)) ?? channels[0]
          const store = stores.find((st) => st.channelId === ch?.id) ?? stores[0]
          out.push({
            id: `pol_${req.itemId}_${code}`,
            itemId: item.id,
            itemName: item.nameEn,
            storeId: store?.id ?? '',
            channelId: ch?.id ?? '',
            storeCode: store?.storeCode ?? '—',
            storeName: store?.name ?? '',
            channel: ch?.name ?? code,
            channelCode: code,
            qty: String(qty),
            uom: item.baseUom,
            baseQty: String(qty),
          })
        }
      }
      return clone({ lines: out })
    }
    return clone({
      items: publicRequirements(date),
      openQuarantine: openQuarantineForDate(date),
    })
  }

  // Correcting an imported order line. The demo keeps the shape honest rather
  // than the arithmetic: it edits the requirement the drill-down is built from.
  if (seg[0] === 'order-lines' && seg[1]) {
    const [, itemId, code] = seg[1].split('_')
    const rows = requirementsByDate[params.get('date') ?? TODAY] ?? []
    const req = rows.find((r) => r.itemId === itemId)
    if (!req || !(code in req.byChannel)) {
      throw new ApiError(404, 'NOT_FOUND', 'Order line not found')
    }
    if (method === 'PATCH') {
      const q = Number(str(b.orderedQty))
      if (!Number.isFinite(q) || q < 0) {
        throw new ApiError(400, 'VALIDATION', 'orderedQty must be a quantity of zero or more')
      }
      req.byChannel[code] = q
      return { ok: true, orderedQty: String(q), baseQty: String(q), notes: [] }
    }
    if (method === 'DELETE') {
      delete req.byChannel[code]
      return { ok: true, notes: [] }
    }
  }

  /* ---- Purchase plans ---- */
  if (seg[0] === 'purchase-plans') {
    if (seg[1] === 'generate' && method === 'POST') {
      const date = params.get('date') ?? TODAY
      const generated = generatePlan(date)
      return { generated, formula: 'additive' }
    }

    const date = seg[1] ?? ''
    if (seg.length === 2 && method === 'GET') {
      return clone({ date, lines: plansByDate[date] ?? [] })
    }

    if (seg[2] === 'lines' && seg[3] && method === 'PATCH') {
      const line = (plansByDate[date] ?? []).find((l) => l.id === seg[3])
      if (!line) throw new ApiError(404, 'NOT_FOUND', 'Plan line not found')
      const raw = b.adjustedQty
      if (raw !== null && raw !== undefined && typeof raw !== 'string') {
        throw new ApiError(400, 'VALIDATION', 'adjustedQty must be a string or null')
      }
      const value = typeof raw === 'string' ? raw.trim() : null
      if (value !== null && value !== '') {
        const n = Number(value)
        if (!Number.isFinite(n) || n < 0) {
          throw new ApiError(400, 'VALIDATION', 'Adjusted quantity must be a non-negative number')
        }
      }
      line.adjustedQty = value === '' || value === null ? null : value
      line.finalQty = line.adjustedQty ?? line.computedQty
      line.changedSinceAdjust = false
      return clone(line)
    }
  }

  /* ---- Purchase entries: edit + Admin correction (FR-PUR-11) ---- */
  if (seg[0] === 'purchases') {
    // GET /purchases?date=…
    if (seg.length === 1 && method === 'GET') {
      const date = params.get('date') ?? TODAY
      return clone({
        purchases: purchaseEntries.filter((p) => p.datetime.slice(0, 10) === date),
      })
    }

    const purchase = purchaseEntries.find((p) => p.id === seg[1])
    const confirmed = (p: PurchaseEntry) => p.lines.some((l) => l.stockInId !== null)

    // PATCH /purchases/{id} — pre-stock-in edit; recompute amount = qty*rate.
    if (seg.length === 2 && method === 'PATCH') {
      if (!purchase) throw new ApiError(404, 'NOT_FOUND', 'Purchase not found')
      if (purchase.status !== 'active') throw new ApiError(409, 'CONFLICT', 'purchase is voided')
      if (confirmed(purchase)) {
        throw new ApiError(409, 'CONFLICT', 'stock-in confirmed; use the Admin correction')
      }
      const edits = Array.isArray(b.lines) ? b.lines : []
      if (edits.length === 0) throw new ApiError(400, 'VALIDATION', 'lines are required')
      const before: Record<string, unknown> = {}
      const after: Record<string, unknown> = {}
      for (const raw of edits) {
        const e = (raw ?? {}) as Record<string, unknown>
        const line = purchase.lines.find((l) => l.id === str(e.lineId))
        if (!line) throw new ApiError(400, 'VALIDATION', 'line does not belong to this purchase')
        const nextQty = e.qty !== undefined ? str(e.qty) : line.qty
        const nextRate = e.rate !== undefined ? str(e.rate) : line.rate
        const nextCrates = e.cratesTaken !== undefined ? Number(e.cratesTaken) : line.cratesTaken
        if (!(Number(nextQty) > 0)) throw new ApiError(400, 'VALIDATION', 'qty must be a positive number')
        if (!(Number(nextRate) > 0)) throw new ApiError(400, 'VALIDATION', 'rate must be a positive number')
        if (!(nextCrates >= 0)) throw new ApiError(400, 'VALIDATION', 'cratesTaken cannot be negative')
        before[line.id] = { qty: line.qty, rate: line.rate, amount: line.amount, cratesTaken: line.cratesTaken }
        line.qty = nextQty
        line.rate = nextRate
        line.cratesTaken = nextCrates
        line.amount = round2(Number(nextQty) * Number(nextRate)).toFixed(2).replace(/\.00$/, '')
        after[line.id] = { qty: line.qty, rate: line.rate, amount: line.amount, cratesTaken: line.cratesTaken }
      }
      pushAudit('purchase.edited', 'purchase', purchase.id, before, after)
      return { ok: true }
    }

    // POST /purchases/{id}/admin-correct — Admin-only compensating reversal.
    if (seg.length === 3 && seg[2] === 'admin-correct' && method === 'POST') {
      if (!purchase) throw new ApiError(404, 'NOT_FOUND', 'Purchase not found')
      if (purchase.status !== 'active') {
        throw new ApiError(409, 'CONFLICT', 'purchase is already voided')
      }
      if (!confirmed(purchase)) {
        throw new ApiError(409, 'CONFLICT', 'no confirmed stock-in on this purchase; edit or void it instead')
      }
      const reversedKhata = purchase.lines.reduce((s, l) => s + Number(l.qty) * Number(l.rate), 0)
      const reversedStockU = purchase.lines.reduce((s, l) => s + Number(l.qty), 0)
      const reversedCrates = purchase.lines.reduce((s, l) => s + l.cratesTaken, 0)
      purchase.status = 'voided'
      pushAudit('purchase.corrected', 'purchase', purchase.id,
        { status: 'active' },
        {
          status: 'voided',
          reversedKhata: String(-reversedKhata),
          reversedStockU: String(-reversedStockU),
          reversedCrates: -reversedCrates,
          reason: str(b.reason),
        })
      return {
        ok: true,
        reversedKhata: String(-reversedKhata),
        reversedStockU: String(-reversedStockU),
        reversedCrates: -reversedCrates,
      }
    }
  }

  /* ---- Stock: current, manual adjustment (FR-STK-06), count (FR-STK-12) ---- */
  if (seg[0] === 'stock') {
    if (seg[1] === 'current' && method === 'GET') {
      return clone({ stock: stockCurrent() })
    }
    if (seg[1] === 'adjustments' && method === 'GET') {
      const recent = [...stockAdjustments].sort((a, z) => z.at.localeCompare(a.at))
      return clone({ adjustments: recent })
    }
    if (seg[1] === 'lots' && method === 'GET') {
      const itemId = params.get('item') ?? ''
      const vendorFilter = params.get('vendor')
      const dateFilter = params.get('date')
      const grades = gradedStock[itemId] ?? {}
      const onHand = {
        A: grades.A !== undefined ? String(grades.A) : undefined,
        B: grades.B !== undefined ? String(grades.B) : undefined,
        U: grades.U !== undefined ? String(grades.U) : undefined,
        total: String((['A', 'B', 'U'] as const).reduce((s, g) => s + Number(grades[g] ?? 0), 0)),
      }
      const lots = (stockLotsByItem[itemId] ?? [])
        .filter((l) => (vendorFilter ? l.vendorId === vendorFilter : true))
        .filter((l) => (dateFilter ? l.date === dateFilter : true))
        .map((l) => ({
          ...l,
          isExcess: Number(l.excessQty) > 0,
          remaining: l.graded ? String(round2(Number(l.gradeA) + Number(l.gradeB))) : l.received,
        }))
        .sort((a, b) => b.date.localeCompare(a.date))
      return clone({ itemId, onHand, lots })
    }

    const poolQty = (itemId: string, grade: 'A' | 'B' | 'U'): number => {
      const g = gradedStock[itemId]
      return g && typeof g[grade] === 'number' ? (g[grade] as number) : 0
    }
    const setPool = (itemId: string, grade: 'A' | 'B' | 'U', qty: number): void => {
      const g = gradedStock[itemId] ?? (gradedStock[itemId] = {})
      g[grade] = qty
    }
    const gradeOf = (): 'A' | 'B' | 'U' => {
      const grade = str(b.grade)
      if (grade !== 'A' && grade !== 'B' && grade !== 'U') {
        throw new ApiError(400, 'VALIDATION', 'grade must be A, B, or U')
      }
      return grade
    }
    const itemOf = () => {
      const item = items.find((it) => it.id === str(b.itemId))
      if (!item) throw new ApiError(400, 'VALIDATION', 'item not found')
      return item
    }

    // POST /stock/adjustments — Admin manual adjustment (signed delta).
    if (seg[1] === 'adjustments' && method === 'POST') {
      const item = itemOf()
      const grade = gradeOf()
      const reason = str(b.reason).trim()
      if (!reason) throw new ApiError(400, 'VALIDATION', 'a reason is required')
      const delta = Number(str(b.delta))
      if (!Number.isFinite(delta) || delta === 0) {
        throw new ApiError(400, 'VALIDATION', 'delta must be a non-zero number')
      }
      const system = poolQty(item.id, grade)
      const next = round2(system + delta)
      if (next < 0) {
        throw new ApiError(409, 'CONFLICT',
          `adjustment would drive stock below zero: current ${system}, delta ${delta}`)
      }
      setPool(item.id, grade, next)
      const rec: MockAdjustment = {
        id: nextId('adj'), itemId: item.id, nameEn: item.nameEn, grade,
        source: 'manual', systemQty: String(system), countedQty: null,
        delta: String(delta), reason, by: 'Admin', at: new Date().toISOString(),
      }
      stockAdjustments.push(rec)
      pushAudit('stock.adjusted', 'item', item.id,
        { grade, qty: String(system) },
        { grade, qty: String(next), delta: String(delta), source: 'manual', reason })
      return { id: rec.id, grade, systemQty: String(system), delta: String(delta), newQty: String(next) }
    }

    // POST /stock/counts — physical count; variance = counted − system.
    if (seg[1] === 'counts' && method === 'POST') {
      const item = itemOf()
      const grade = gradeOf()
      const reason = str(b.reason).trim()
      if (!reason) throw new ApiError(400, 'VALIDATION', 'a reason is required')
      const counted = Number(str(b.countedQty))
      if (!Number.isFinite(counted) || counted < 0) {
        throw new ApiError(400, 'VALIDATION', 'countedQty must be zero or a positive number')
      }
      const system = poolQty(item.id, grade)
      const variance = round2(counted - system)
      setPool(item.id, grade, round2(counted))
      lastCountByItem[item.id] = isoDateLocal()
      const rec: MockAdjustment = {
        id: nextId('adj'), itemId: item.id, nameEn: item.nameEn, grade,
        source: 'count', systemQty: String(system), countedQty: String(counted),
        delta: String(variance), reason, by: 'Supervisor User', at: new Date().toISOString(),
      }
      stockAdjustments.push(rec)
      pushAudit('stock.counted', 'item', item.id,
        { grade, qty: String(system) },
        { grade, qty: String(counted), delta: String(variance), source: 'count', countedQty: String(counted), reason })
      return {
        id: rec.id, grade, systemQty: String(system),
        countedQty: String(counted), variance: String(variance), newQty: String(counted),
      }
    }
  }

  /* ---- Crates & assets (M8 dashboard, adjustment, opening) ---- */
  if (seg[0] === 'crates') {
    if (seg[1] === 'balances' && method === 'GET') {
      const vendorSide = Object.entries(crateVendorBal)
        .filter(([, bal]) => bal.outstanding !== 0)
        .map(([id, bal]) => ({
          vendorId: id, name: vendors.find((v) => v.id === id)?.name ?? id,
          crates: String(bal.outstanding), ageDays: bal.ageDays,
        }))
      const storeSide: Array<Record<string, unknown>> = []
      for (const [storeId, assets] of Object.entries(crateStoreBal)) {
        const store = stores.find((s) => s.id === storeId)
        const channel = channels.find((c) => c.id === store?.channelId)?.code ?? ''
        for (const [assetType, bal] of Object.entries(assets)) {
          if (bal.outstanding === 0) continue
          storeSide.push({
            storeId, storeName: store?.name ?? storeId, channel, assetType,
            outstanding: String(bal.outstanding), returned: String(bal.returned),
            adjusted: String(bal.adjusted), ageDays: bal.ageDays,
          })
        }
      }
      return clone({ vendorSide, storeSide })
    }

    if (seg[1] === 'adjustments' && method === 'POST') {
      const scope = str(b.scope)
      const id = str(b.id)
      const assetType = str(b.assetType)
      const adjustType = str(b.adjustType)
      const count = Number(b.count)
      const reason = str(b.reason).trim()
      if (!reason) throw new ApiError(400, 'VALIDATION', 'a reason is required')
      if (!(count > 0)) throw new ApiError(400, 'VALIDATION', 'a positive count is required')
      if (!['damaged', 'lost', 'found'].includes(adjustType)) {
        throw new ApiError(400, 'VALIDATION', 'adjustType must be damaged, lost, or found')
      }
      const sign = adjustType === 'found' ? 1 : -1
      let bal: { outstanding: number } | undefined
      let storeRef: MockCrateStore | undefined
      if (scope === 'vendor') bal = crateVendorBal[id]
      else if (scope === 'store') { storeRef = crateStoreBal[id]?.[assetType]; bal = storeRef }
      else throw new ApiError(400, 'VALIDATION', 'scope must be vendor or store')
      if (!bal) throw new ApiError(400, 'VALIDATION', 'no balance for that target')
      const next = bal.outstanding + sign * count
      if (next < 0) {
        throw new ApiError(409, 'CONFLICT', `adjustment exceeds the outstanding ${assetType} balance of ${bal.outstanding}`)
      }
      bal.outstanding = next
      if (storeRef) storeRef.adjusted += -sign * count
      pushAudit('crate.adjusted', scope, id, null, { assetType, adjustType, count, reason })
      return { ok: true }
    }

    if (seg[1] === 'opening-balances' && method === 'POST') {
      const entries = Array.isArray(b.entries) ? (b.entries as Array<Record<string, unknown>>) : []
      if (entries.length === 0) throw new ApiError(400, 'VALIDATION', 'entries are required')
      for (const e of entries) {
        const scope = str(e.scope), id = str(e.id), assetType = str(e.assetType)
        if (!id || !(Number(e.count) > 0)) throw new ApiError(400, 'VALIDATION', 'each entry needs an id and a positive count')
        if (crateOpeningSeeded.has(`${scope}|${id}|${assetType}`)) {
          throw new ApiError(409, 'CONFLICT', `opening balance already set for ${scope} ${id} ${assetType}`)
        }
      }
      for (const e of entries) {
        const scope = str(e.scope), id = str(e.id), assetType = str(e.assetType), count = Number(e.count)
        crateOpeningSeeded.add(`${scope}|${id}|${assetType}`)
        if (scope === 'vendor') {
          crateVendorBal[id] = { outstanding: (crateVendorBal[id]?.outstanding ?? 0) + count, ageDays: 0 }
        } else {
          crateStoreBal[id] = crateStoreBal[id] ?? {}
          const cur = crateStoreBal[id][assetType] ?? { outstanding: 0, returned: 0, adjusted: 0, ageDays: 0 }
          crateStoreBal[id][assetType] = { ...cur, outstanding: cur.outstanding + count }
        }
      }
      return { seeded: entries.length }
    }
  }

  /* ---- Packing board & workers ---- */
  if (seg[0] === 'packing') {
    if (seg[1] === 'board' && method === 'GET') {
      const date = params.get('date') ?? TODAY
      // The distinct bases across the day's allotted items — the board totals
      // may only claim a unit when this has exactly one entry.
      const bases = [
        ...new Set(
          workOrders
            .filter((wo) => wo.fulfilmentDate === date && wo.status !== 'cancelled')
            .flatMap((wo) => wo.lines)
            .map((l) => items.find((it) => it.id === l.itemId)?.baseUom ?? 'kg'),
        ),
      ].sort()
      return clone({ workers: packingBoard(date), bases })
    }
    if (seg[1] === 'workers' && method === 'GET') {
      return clone({ workers: packingWorkers })
    }
    // Which channels each packer works. Kept in the demo because the panel is
    // now on the packing page, and a tab that errors reads as a broken product.
    if (seg[1] === 'rota' && seg.length === 2 && method === 'GET') {
      return clone({
        packers: packingWorkers
          .filter((w) => w.role === 'packer')
          .map((w) => ({
            userId: w.id,
            name: w.name,
            phone: '',
            status: 'active',
            roles: ['Packer'],
            channelIds: packerChannels[w.id] ?? [],
          })),
      })
    }
    if (seg[1] === 'rota' && seg[2] && method === 'PUT') {
      const ids = Array.isArray(b.channelIds) ? (b.channelIds as string[]) : []
      if (!packingWorkers.some((w) => w.id === seg[2] && w.role === 'packer')) {
        throw new ApiError(400, 'VALIDATION',
          'this person does not hold the packer role, so channels cannot be assigned to them')
      }
      packerChannels[seg[2]] = [...new Set(ids)]
      return { ok: true, channels: packerChannels[seg[2]].length }
    }
  }

  /* ---- Work orders ---- */
  if (seg[0] === 'work-orders') {
    if (seg.length === 1 && method === 'GET') {
      const date = params.get('date') ?? TODAY
      return clone({
        workOrders: workOrders.filter((w) => w.fulfilmentDate === date).map(publicWorkOrder),
      })
    }

    if (seg.length === 1 && method === 'POST') {
      const fulfilmentDate = str(b.fulfilmentDate)
      if (!fulfilmentDate) throw new ApiError(400, 'VALIDATION', 'Fulfilment date is required')
      const worker = packingWorkers.find((w) => w.id === str(b.assignedUserId))
      if (!worker) throw new ApiError(400, 'VALIDATION', 'Pick a worker to assign the order to')
      const rawLines = Array.isArray(b.lines) ? b.lines : []
      if (rawLines.length === 0) {
        throw new ApiError(400, 'VALIDATION', 'A work order needs at least one line')
      }

      // Availability: 100 kg graded per item+grade minus what other work
      // orders on the date already reserve (lines in this request count too).
      const askedSoFar = new Map<string, number>()
      const lines: WorkOrderLine[] = []
      for (const raw of rawLines) {
        const l = (raw ?? {}) as Record<string, unknown>
        const item = items.find((it) => it.id === str(l.itemId))
        if (!item) throw new ApiError(400, 'VALIDATION', 'Unknown item on a work-order line')
        const grade = l.grade === 'B' ? 'B' : 'A'
        const target = Number(l.targetQty)
        if (!Number.isFinite(target) || target <= 0) {
          throw new ApiError(400, 'VALIDATION', `Target quantity for ${item.nameEn} must be greater than zero`)
        }
        const key = `${item.id}:${grade}`
        const reserved = reservedQty(fulfilmentDate, item.id, grade) + (askedSoFar.get(key) ?? 0)
        const available = Math.max(GRADED_POOL - reserved, 0)
        if (target > available) {
          throw new ApiError(
            409,
            'CONFLICT',
            `Only ${round2(available)} ${item.baseUom} of ${item.nameEn} grade ${grade} is unreserved for ${fulfilmentDate}` +
              ` — ${GRADED_POOL} ${item.baseUom} graded, ${round2(reserved)} ${item.baseUom} already allotted to work orders.`,
          )
        }
        askedSoFar.set(key, (askedSoFar.get(key) ?? 0) + target)

        const store = stores.find((s) => s.id === str(l.storeId))
        const packCount = Number(l.packCount)
        lines.push({
          id: nextId('wol'),
          itemId: item.id,
          nameEn: item.nameEn,
          nameHi: item.nameHi,
          grade,
          targetQty: String(target),
          packCount: Number.isFinite(packCount) && packCount > 0 ? packCount : null,
          storeCode: store ? store.storeCode : null,
          // 'assigned' is what the backend writes for a new line; 'open' was a
          // mock-only spelling the UI's status switch never matched.
          status: 'assigned',
          atRisk: false,
          packedQty: '0',
        })
      }

      const id = nextId('wo')
      workOrders.push({
        id,
        fulfilmentDate,
        assignedUserId: worker.id,
        assignedName: worker.name,
        status: 'open',
        lines,
      })
      return { id }
    }

    const wo = workOrders.find((w) => w.id === seg[1])
    if (!wo) throw new ApiError(404, 'NOT_FOUND', 'Work order not found')

    if (seg[2] === 'reassign' && method === 'POST') {
      const to = packingWorkers.find((w) => w.id === str(b.toUserId))
      if (!to) throw new ApiError(400, 'VALIDATION', 'Pick a worker to move the lines to')
      if (to.id === wo.assignedUserId) {
        throw new ApiError(409, 'CONFLICT', `This work order is already assigned to ${to.name}`)
      }
      const moving = wo.lines.filter((l) => l.status !== 'packed')
      if (moving.length === 0) {
        throw new ApiError(409, 'CONFLICT', 'Every line is already packed — nothing left to move')
      }
      wo.lines = wo.lines.filter((l) => l.status === 'packed')
      if (wo.lines.length === 0) {
        workOrders.splice(workOrders.indexOf(wo), 1)
      } else {
        wo.status = 'completed'
      }
      const newWorkOrderId = nextId('wo')
      workOrders.push({
        id: newWorkOrderId,
        fulfilmentDate: wo.fulfilmentDate,
        assignedUserId: to.id,
        assignedName: to.name,
        status: 'open',
        lines: moving,
      })
      return { newWorkOrderId, movedLines: moving.length }
    }
  }

  /* ---- Segregation ---- */
  if (seg[0] === 'segregation') {
    if (seg.length === 1 && method === 'GET') {
      const date = params.get('date') ?? TODAY
      return clone({ stores: segregationByDate[date] ?? [] })
    }

    if (seg[1] === 'lines' && seg[2] && method === 'PATCH') {
      let line = null
      for (const dayStores of Object.values(segregationByDate)) {
        for (const store of dayStores) {
          const found = store.lines.find((l) => l.id === seg[2])
          if (found) line = found
        }
      }
      if (!line) throw new ApiError(404, 'NOT_FOUND', 'Segregation line not found')

      const raw = b.confirmedQty
      let confirmed: number
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        // Empty body = confirm at the packed quantity.
        confirmed = Number(line.packedQty)
      } else {
        confirmed = Number(raw)
        if (!Number.isFinite(confirmed) || confirmed < 0) {
          throw new ApiError(400, 'VALIDATION', 'Confirmed quantity must be a non-negative number')
        }
      }
      line.confirmedQty = String(round2(confirmed))
      line.status = 'confirmed'
      line.delta = String(round2(confirmed - Number(line.poQty)))
      return clone(line)
    }

    if (seg[1] === 'lines' && seg[2] && seg[3] === 'split' && method === 'POST') {
      const toStoreId = str(b.toStoreId)
      const qty = Number(b.qty)
      if (!toStoreId || !(qty > 0)) throw new ApiError(400, 'VALIDATION', 'toStoreId and a positive qty are required')
      let src: SegregationLine | null = null
      let srcStore: SegregationStore | null = null
      let day = TODAY
      for (const [d, dayStores] of Object.entries(segregationByDate)) {
        for (const store of dayStores) {
          const found = store.lines.find((l) => l.id === seg[2])
          if (found) { src = found; srcStore = store; day = d }
        }
      }
      if (!src || !srcStore) throw new ApiError(404, 'NOT_FOUND', 'Segregation line not found')
      if (srcStore.storeId === toStoreId) throw new ApiError(400, 'VALIDATION', 'cannot split a line to its own store')
      const effective = src.confirmedQty != null ? Number(src.confirmedQty) : Number(src.packedQty)
      if (qty > effective) throw new ApiError(400, 'VALIDATION', `split of ${qty} exceeds the line's ${effective}`)
      const dest = (segregationByDate[day] ?? []).find((s) => s.storeId === toStoreId)
      if (!dest) throw new ApiError(400, 'VALIDATION', 'destination store not found')

      src.packedQty = String(round2(Number(src.packedQty) - qty))
      if (src.confirmedQty != null) src.confirmedQty = String(round2(Number(src.confirmedQty) - qty))
      const srcEff = src.confirmedQty != null ? Number(src.confirmedQty) : Number(src.packedQty)
      src.delta = String(round2(srcEff - Number(src.poQty)))

      const dl = dest.lines.find((l) => l.itemId === src!.itemId && l.grade === src!.grade)
      if (dl) {
        dl.packedQty = String(round2(Number(dl.packedQty) + qty))
        dl.status = 'pending'
        dl.confirmedQty = null
        dl.delta = String(round2(Number(dl.packedQty) - Number(dl.poQty)))
      } else {
        dest.lines.push({
          id: nextId('sgl'), itemId: src.itemId, nameEn: src.nameEn, grade: src.grade,
          packedQty: String(round2(qty)), confirmedQty: null, packCount: src.packCount,
          labelStatus: src.labelStatus, status: 'pending', poQty: '0', delta: String(round2(qty)),
        })
        dest.complete = false
      }
      return { ok: true, movedQty: String(round2(qty)), toStoreId }
    }

    if (seg[1] === 'stores' && seg[2] && seg[3] === 'complete' && method === 'POST') {
      const date = str(b.date) || TODAY
      const store = (segregationByDate[date] ?? []).find((s) => s.storeId === seg[2])
      if (!store) throw new ApiError(404, 'NOT_FOUND', `No segregation for this store on ${date}`)
      if (store.complete) {
        throw new ApiError(409, 'CONFLICT', `${store.storeCode} is already marked complete`)
      }
      const pending = store.lines.filter((l) => l.status !== 'confirmed').length
      const overrideReason = str(b.overrideReason)
      if (pending > 0 && !overrideReason) {
        throw new ApiError(
          409,
          'CONFLICT',
          `${store.storeCode} still has ${pending} unconfirmed line${pending === 1 ? '' : 's'} — confirm them or give an override reason.`,
        )
      }
      store.complete = true
      return { complete: true }
    }
  }

  /* ---- Drivers (B5) ---- */
  if (seg[0] === 'drivers') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ drivers: drivers.map(publicDriver) })
    }

    if (seg.length === 1 && method === 'POST') {
      const userId = str(b.userId)
      const licenseNumber = str(b.licenseNumber)
      const licenseExpiry = str(b.licenseExpiry)
      if (!userId) throw new ApiError(400, 'VALIDATION', 'A driver user id is required')
      if (!licenseNumber) throw new ApiError(400, 'VALIDATION', 'Licence number is required')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(licenseExpiry)) {
        throw new ApiError(400, 'VALIDATION', 'Licence expiry must be a date (YYYY-MM-DD)')
      }
      const kycMediaIds = Array.isArray(b.kycMediaIds) ? b.kycMediaIds.map((m) => String(m)) : []
      const existing = drivers.find((d) => d.userId === userId)
      if (existing) {
        // Upsert: the operator re-posts to refresh licence details.
        existing.licenseNumber = licenseNumber
        existing.licenseExpiry = licenseExpiry
        existing.address = str(b.address)
        existing.kycMediaIds = kycMediaIds
      } else {
        drivers.push({
          userId,
          // The backend resolves name/phone from the user record; the
          // mock has no user directory, so derive a readable stand-in.
          name: `Driver ${userId.slice(0, 8)}`,
          phone: '',
          licenseNumber,
          licenseExpiry,
          address: str(b.address),
          kycMediaIds,
        })
      }
      return { ok: true }
    }
  }

  /* ---- Dispatches (B5) ---- */
  // Request #8: the supervisor's per-line check before send-off.
  if (seg[0] === 'dispatch-lines' && seg[2] === 'verify' && method === 'POST') {
    for (const d of dispatches) {
      const line = d.lines.find((l) => l.id === seg[1])
      if (!line) continue
      if (d.status !== 'draft') {
        throw new ApiError(409, 'CONFLICT', 'The trip has already been sent off; its checks are frozen')
      }
      if (b.unverify === true) {
        line.verifiedAt = null
        line.verifiedById = null
      } else {
        line.verifiedAt = new Date().toISOString()
        line.verifiedById = appUsers[0]?.id ?? null
      }
      return { ok: true }
    }
    throw new ApiError(404, 'NOT_FOUND', 'Dispatch line not found')
  }

  if (seg[0] === 'dispatches') {
    if (seg.length === 1 && method === 'GET') {
      const date = params.get('date') ?? TODAY
      return clone({
        dispatches: dispatches.filter((d) => d.fulfilmentDate === date).map(publicDispatch),
      })
    }

    if (seg.length === 1 && method === 'POST') {
      const fulfilmentDate = str(b.fulfilmentDate)
      if (!fulfilmentDate) throw new ApiError(400, 'VALIDATION', 'Fulfilment date is required')
      assertDayOpen(fulfilmentDate)
      const driver = drivers.find((d) => d.userId === str(b.driverUserId))
      if (!driver) throw new ApiError(400, 'VALIDATION', 'Pick a driver for the trip')
      const vehicleNumber = str(b.vehicleNumber)
      if (!vehicleNumber) throw new ApiError(400, 'VALIDATION', 'Vehicle number is required')
      const rawStores = Array.isArray(b.stores) ? b.stores : []
      if (rawStores.length === 0) {
        throw new ApiError(400, 'VALIDATION', 'Pick at least one store for the trip')
      }

      const lines: MockTripLine[] = []
      for (const raw of rawStores) {
        const s = (raw ?? {}) as Record<string, unknown>
        const segStore = (segregationByDate[fulfilmentDate] ?? []).find(
          (st) => st.storeId === str(s.storeId),
        )
        if (!segStore) {
          throw new ApiError(400, 'VALIDATION', 'A picked store has no segregation for this date')
        }
        if (!segStore.complete) {
          throw new ApiError(
            409,
            'CONFLICT',
            `${segStore.storeCode} is not segregation-complete — confirm its lines and mark the store complete before dispatch.`,
          )
        }
        for (const line of segStore.lines) {
          const item = items.find((it) => it.id === line.itemId)
          lines.push({
            id: nextId('dl'),
            itemId: line.itemId,
            storeCode: segStore.storeCode,
            nameEn: line.nameEn,
            nameHi: item?.nameHi ?? '',
            grade: line.grade,
            qty: line.confirmedQty ?? line.packedQty,
          })
        }
      }

      const id = nextId('dsp')
      dispatches.push({
        id,
        fulfilmentDate,
        driverUserId: driver.userId,
        driverName: driver.name,
        vehicleNumber,
        gate: str(b.gate),
        status: 'draft',
        lines,
      })
      return { id, lines: lines.length }
    }

    const dispatch = dispatches.find((d) => d.id === seg[1])
    if (!dispatch) throw new ApiError(404, 'NOT_FOUND', 'Dispatch not found')

    if (seg[2] === 'confirm' && method === 'POST') {
      assertDayOpen(dispatch.fulfilmentDate)
      if (dispatch.status === 'confirmed') {
        throw new ApiError(409, 'CONFLICT', `${dispatch.id} has already been confirmed`)
      }
      // Request #8: every line has to have been checked against what is
      // loaded. Mirrored here so the demo build cannot show a confirmation the
      // real server would refuse.
      const unverified = dispatch.lines.filter((l) => !l.verifiedAt).length
      if (unverified > 0) {
        throw new ApiError(
          409,
          'CONFLICT',
          `${unverified} item(s) on this trip have not been verified — check each line against what is loaded before sending the van off`,
        )
      }
      dispatch.status = 'confirmed'
      return { ok: true }
    }

    if (seg[2] === 'trip' && method === 'GET') {
      return clone({
        vehicleNumber: dispatch.vehicleNumber,
        status: dispatch.status,
        lines: dispatch.lines.map(publicTripLine),
        departedAt: dispatch.departedAt ?? null,
        returnedAt: dispatch.returnedAt ?? null,
      })
    }

    if (seg[2] === 'rtv' && method === 'GET') {
      return clone({
        lines: rtvLines.filter((l) => l.dispatchId === dispatch.id).map(publicRtvLine),
      })
    }
  }

  /* ---- RTV re-inspection (B5) ---- */
  if (seg[0] === 'rtv-lines' && seg[2] === 'reinspect' && method === 'POST') {
    const line = rtvLines.find((l) => l.id === seg[1])
    if (!line) throw new ApiError(404, 'NOT_FOUND', 'RTV line not found')
    const dispatch = dispatches.find((d) => d.id === line.dispatchId)
    if (dispatch) assertDayOpen(dispatch.fulfilmentDate)
    if (line.reinspected) {
      throw new ApiError(409, 'CONFLICT', 'This line has already been re-inspected')
    }
    if (line.type === 'not_sent') {
      throw new ApiError(
        400,
        'VALIDATION',
        'Not-sent lines return to stock whole — only damaged or gate-rejected lines are re-inspected',
      )
    }
    const good = Number(b.goodQty)
    const waste = Number(b.wasteQty)
    if (!Number.isFinite(good) || good < 0 || !Number.isFinite(waste) || waste < 0) {
      throw new ApiError(400, 'VALIDATION', 'Good and waste quantities must be non-negative numbers')
    }
    if (round2(good + waste) !== round2(line.qty)) {
      throw new ApiError(
        400,
        'VALIDATION',
        `Good + waste must add up to the returned quantity (${line.qty})`,
      )
    }
    const videoMediaId = str(b.videoMediaId)
    if (waste > 0 && !videoMediaId) {
      throw new ApiError(
        400,
        'VALIDATION',
        'Waste needs video evidence — record the waste video on the mobile app before re-inspecting.',
      )
    }
    line.reinspected = true
    line.goodQty = good
    line.wasteQty = waste
    line.videoMediaId = videoMediaId || null
    return { ok: true }
  }

  /* ---- Loss report & day close (B5) ---- */
  if (seg[0] === 'loss' && method === 'GET') {
    const date = params.get('date') ?? TODAY
    // Provisional while within the 7-day RTV window; final once elapsed.
    const status = date >= isoDateLocal(-7) ? 'provisional' : 'final'
    return clone({ date, channels: lossChannels(date), closed: closedDays.has(date), status })
  }

  if (seg[0] === 'days' && seg.length === 3 && method === 'POST') {
    const date = seg[1] ?? ''
    if (seg[2] === 'close') {
      if (closedDays.has(date)) {
        throw new ApiError(409, 'CONFLICT', `${date} is already closed`)
      }
      closedDays.add(date)
      return { closed: true }
    }
    if (seg[2] === 'reopen') {
      if (!closedDays.has(date)) {
        throw new ApiError(409, 'CONFLICT', `${date} is not closed`)
      }
      closedDays.delete(date)
      return { reopened: true }
    }
  }

  /* ---- POs & invoices (B5) ---- */
  if (seg[0] === 'pos' && method === 'GET') {
    const date = params.get('date') ?? TODAY
    return clone({ pos: pos.filter((p) => p.date === date).map(publicPo) })
  }

  if (seg[0] === 'invoices') {
    if (seg[1] === 'from-po' && seg[2] && method === 'POST') {
      const po = pos.find((p) => p.id === seg[2])
      if (!po) throw new ApiError(404, 'NOT_FOUND', 'PO not found')
      assertDayOpen(po.date)
      if (invoices.some((inv) => inv.poId === po.id)) {
        throw new ApiError(
          409,
          'CONFLICT',
          `An invoice already exists for ${po.id} — open it from the invoice list`,
        )
      }
      const confirmed = dispatches.filter(
        (d) => d.fulfilmentDate === po.date && d.status === 'confirmed',
      )
      const confirmedIds = new Set(confirmed.map((d) => d.id))
      const tripLines = confirmed.flatMap((d) =>
        d.lines.filter((l) => l.storeCode === po.storeCode),
      )
      if (tripLines.length === 0) {
        throw new ApiError(
          409,
          'CONFLICT',
          `No confirmed dispatches for ${po.storeCode} on ${po.date} — confirm the trip at the gate before invoicing.`,
        )
      }

      // billable = dispatched − not sent − gate rejected − damaged,
      // pulling the typed quantities from the trip's RTV lines.
      const lines: MockInvoiceLine[] = tripLines.map((tl) => {
        const typed = { not_sent: 0, damaged: 0, gate_rejected: 0 }
        for (const r of rtvLines) {
          if (!confirmedIds.has(r.dispatchId)) continue
          if (r.storeCode !== po.storeCode || r.itemId !== tl.itemId || r.grade !== tl.grade) continue
          typed[r.type] += r.qty
        }
        const dispatched = Number(tl.qty)
        const billable = round2(
          Math.max(dispatched - typed.not_sent - typed.gate_rejected - typed.damaged, 0),
        )
        return {
          id: nextId('invl'),
          itemId: tl.itemId,
          nameEn: tl.nameEn,
          grade: tl.grade,
          dispatchedQty: dispatched,
          notSentQty: typed.not_sent,
          gateRejectedQty: typed.gate_rejected,
          damagedQty: typed.damaged,
          billableQty: billable,
          overridden: false,
          rate: billingRate(tl.itemId, tl.grade),
        }
      })

      const invoice: MockInvoice = {
        id: nextId('inv'),
        poId: po.id,
        date: po.date,
        storeCode: po.storeCode,
        channel: po.channel,
        status: 'draft',
        number: null,
        lines,
      }
      invoices.push(invoice)
      return { id: invoice.id, grandTotal: money(invoiceGrandTotal(invoice)) }
    }

    if (seg.length === 1 && method === 'GET') {
      // Filter by channel, store code and date range (FR-INV-06); a single
      // ?date= maps to from=to, and no filter at all defaults to today.
      const channel = params.get('channel')
      const store = params.get('store')
      let from = params.get('from') ?? ''
      let to = params.get('to') ?? ''
      const date = params.get('date')
      if (date) { from = date; to = date }
      if (!from && !to && !channel && !store) { from = TODAY; to = TODAY }
      const list = invoices.filter(
        (i) =>
          (!channel || i.channel === channel) &&
          (!store || i.storeCode === store) &&
          (!from || i.date >= from) &&
          (!to || i.date <= to),
      )
      return clone({ invoices: list.map(publicInvoiceSummary) })
    }

    const invoice = invoices.find((i) => i.id === seg[1])
    if (!invoice) throw new ApiError(404, 'NOT_FOUND', 'Invoice not found')

    if (seg.length === 2 && method === 'GET') {
      return clone(publicInvoiceDetail(invoice))
    }

    if (seg[2] === 'lines' && seg[3] && method === 'PATCH') {
      if (invoice.status === 'issued') {
        throw new ApiError(
          409,
          'CONFLICT',
          `Invoice ${invoice.number} has been issued — billable quantities are locked`,
        )
      }
      assertDayOpen(invoice.date)
      const line = invoice.lines.find((l) => l.id === seg[3])
      if (!line) throw new ApiError(404, 'NOT_FOUND', 'Invoice line not found')
      const billable = Number(b.billableQty)
      if (!Number.isFinite(billable) || billable < 0) {
        throw new ApiError(400, 'VALIDATION', 'Billable quantity must be a non-negative number')
      }
      if (billable > line.dispatchedQty) {
        throw new ApiError(
          400,
          'VALIDATION',
          `Billable cannot exceed the dispatched quantity (${line.dispatchedQty})`,
        )
      }
      const computed = round2(
        line.dispatchedQty - line.notSentQty - line.gateRejectedQty - line.damagedQty,
      )
      line.billableQty = round2(billable)
      line.overridden = line.billableQty !== computed
      return { ok: true }
    }

    if (seg[2] === 'issue' && method === 'POST') {
      if (invoice.status === 'issued') {
        throw new ApiError(
          409,
          'CONFLICT',
          `Invoice ${invoice.number} has already been issued — numbering is permanent`,
        )
      }
      assertDayOpen(invoice.date)
      invoice.status = 'issued'
      invoice.number = nextInvoiceNumber()
      return { number: invoice.number }
    }

    if (seg[2] === 'correct' && method === 'POST') {
      if (invoice.status !== 'issued') {
        throw new ApiError(409, 'CONFLICT', 'Only an issued invoice can be corrected')
      }
      const corrective: MockInvoice = {
        id: nextId('inv'),
        poId: invoice.poId,
        date: invoice.date,
        storeCode: invoice.storeCode,
        channel: invoice.channel,
        status: 'draft',
        number: null,
        correctedOfId: invoice.id,
        lines: invoice.lines.map((l) => ({ ...l, id: nextId('invl') })),
      }
      invoice.status = 'corrected'
      invoices.push(corrective)
      return { id: corrective.id, correctedOfId: invoice.id }
    }
  }

  /* ---- Analytics (B6 reports) ---- */
  if (seg[0] === 'analytics' && method === 'GET') {
    if (seg[1] === 'wastage') {
      const from = params.get('from') ?? isoDateLocal(-6)
      const to = params.get('to') ?? TODAY
      const itemIds = (params.get('items') ?? '').split(',').filter(Boolean)
      const rows = wastageRows
        .filter((w) => w.day >= from && w.day <= to)
        .filter((w) => itemIds.length === 0 || itemIds.includes(w.itemId))
        .map(publicWastageRow)
        .sort((a, b) => a.day.localeCompare(b.day) || a.nameEn.localeCompare(b.nameEn))
      return clone({ from, to, rows })
    }
    if (seg[1] === 'top-items') {
      // Ranked by revenue, the way the server returns it. Onion and Tomato sit
      // well under 90% fill so the purchase screen's shortfall badge has
      // something to show in the standalone preview.
      return clone({
        rows: [
          { itemId: 'itm_apple', nameEn: 'Apple Shimla', demandedQty: '1240', soldQty: '1190', fillPct: '95.97', revenue: '196350', stores: 8, orderLines: 96 },
          { itemId: 'itm_tomato', nameEn: 'Tomato hybrid', demandedQty: '980', soldQty: '742', fillPct: '75.71', revenue: '29680', stores: 8, orderLines: 88 },
          { itemId: 'itm_onion', nameEn: 'Onion Nashik', demandedQty: '860', soldQty: '498', fillPct: '57.91', revenue: '17430', stores: 8, orderLines: 81 },
          { itemId: 'itm_beans', nameEn: 'Beans French', demandedQty: '410', soldQty: '396', fillPct: '96.59', revenue: '15840', stores: 7, orderLines: 54 },
          { itemId: 'itm_coriander', nameEn: 'Coriander bunch', demandedQty: '620', soldQty: '620', fillPct: '100', revenue: '12400', stores: 8, orderLines: 72 },
          { itemId: 'itm_okra', nameEn: 'Okra', demandedQty: '350', soldQty: '287', fillPct: '82', revenue: '10045', stores: 6, orderLines: 44 },
          { itemId: 'itm_potato', nameEn: 'Potato', demandedQty: '1500', soldQty: '1485', fillPct: '99', revenue: '29700', stores: 8, orderLines: 90 },
          { itemId: 'itm_watermelon', nameEn: 'Watermelon kiran', demandedQty: '210', soldQty: '150', fillPct: '71.43', revenue: '3750', stores: 4, orderLines: 22 },
        ],
      })
    }

    if (seg[1] === 'vendor-waste') {
      return clone({
        vendors: [
          { vendorId: 'vw-1', vendor: 'Sadar Mandi Stall', inspected: '300', reject: '36', wastePct: '12' },
          { vendorId: 'vw-2', vendor: 'Jabalpur Mandi Traders', inspected: '2118', reject: '60', wastePct: '2.83' },
          { vendorId: 'vw-3', vendor: 'Krishna Farms (premium)', inspected: '300', reject: '6', wastePct: '2' },
        ],
        items: [
          { vendorId: 'vw-1', itemId: 'vwi-1', nameEn: 'Tomato (hybrid)', inspected: '120', reject: '18', wastePct: '15' },
          { vendorId: 'vw-1', itemId: 'vwi-2', nameEn: 'Green Chilli', inspected: '90', reject: '10', wastePct: '11.11' },
          { vendorId: 'vw-2', itemId: 'vwi-3', nameEn: 'Banana 3 pcs', inspected: '400', reject: '12', wastePct: '3' },
          { vendorId: 'vw-3', itemId: 'vwi-4', nameEn: 'Onion (Nashik)', inspected: '150', reject: '3', wastePct: '2' },
        ],
      })
    }
    if (seg[1] === 'sales') {
      const from = params.get('from') ?? isoDateLocal(-2)
      const to = params.get('to') ?? TODAY
      const rows = salesRows
        .filter((s) => s.day >= from && s.day <= to)
        .map(publicSalesRow)
        .sort(
          (a, b) =>
            a.day.localeCompare(b.day) ||
            a.channel.localeCompare(b.channel) ||
            a.nameEn.localeCompare(b.nameEn),
        )
      return clone({ from, to, rows })
    }
    if (seg[1] === 'fill-rate') {
      const date = params.get('date') ?? TODAY
      return clone({ date, rows: fillRateRows(date) })
    }
    if (seg[1] === 'count-variance') {
      const from = params.get('from') ?? isoDateLocal(-6)
      const to = params.get('to') ?? TODAY
      const rows = stockAdjustments
        .filter((a) => a.source === 'count')
        .map((a) => ({ a, day: a.at.slice(0, 10) }))
        .filter((e) => e.day >= from && e.day <= to)
        .map((e) => ({
          day: e.day,
          itemId: e.a.itemId,
          nameEn: e.a.nameEn,
          nameHi: items.find((it) => it.id === e.a.itemId)?.nameHi ?? '',
          grade: e.a.grade,
          variance: e.a.delta,
          value: String(round2(Number(e.a.delta) * mockRate(e.a.itemId))),
        }))
        .sort(
          (x, y) =>
            y.day.localeCompare(x.day) ||
            x.nameEn.localeCompare(y.nameEn) ||
            x.grade.localeCompare(y.grade),
        )
      return clone({ from, to, rows })
    }
    if (seg[1] === 'stock-valuation') {
      const rows = stockCurrent()
        .map((s) => {
          const onHand = (['A', 'B', 'U'] as const).reduce(
            (sum, g) => sum + Number(s.byGrade[g] ?? 0),
            0,
          )
          const item = items.find((it) => it.id === s.itemId)
          const avgRate = mockRate(s.itemId)
          return {
            itemId: s.itemId,
            nameEn: s.nameEn,
            nameHi: item?.nameHi ?? '',
            baseUom: item?.baseUom ?? 'kg',
            onHand: String(round2(onHand)),
            avgRate: String(avgRate),
            value: String(round2(onHand * avgRate)),
          }
        })
        .filter((r) => Number(r.onHand) !== 0)
      return clone({ rows })
    }
  }

  /* ---- Users (B6) ---- */
  if (seg[0] === 'users') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ users: appUsers.map(publicUser) })
    }

    if (seg.length === 1 && method === 'POST') {
      const name = str(b.name)
      const phone = str(b.phone)
      const role = roles.find((r) => r.id === str(b.roleId))
      if (!name) throw new ApiError(400, 'VALIDATION', 'Name is required')
      if (!phone) throw new ApiError(400, 'VALIDATION', 'Phone is required')
      if (!role) throw new ApiError(400, 'VALIDATION', 'Pick a role for the employee')
      if (appUsers.some((u) => u.phone === phone)) {
        throw new ApiError(409, 'CONFLICT', `An employee with phone ${phone} already exists`)
      }
      const details =
        b.details && typeof b.details === 'object' && !Array.isArray(b.details)
          ? (b.details as Record<string, string>)
          : null
      const user: MockUser = {
        id: nextId('usr'),
        name,
        phone,
        roleId: role.id,
        extraRoleIds: Array.isArray(b.roleIds)
          ? (b.roleIds as string[]).filter((id) => id !== role.id)
          : [],
        status: 'active',
        details,
      }
      appUsers.push(user)
      pushAudit('user.create', 'user', user.id, null, { name, phone, roleId: role.id })
      return { id: user.id }
    }

    const user = appUsers.find((u) => u.id === seg[1])
    if (!user) throw new ApiError(404, 'NOT_FOUND', 'User not found')

    if (seg.length === 2 && method === 'PATCH') {
      const before = { name: user.name, roleId: user.roleId, status: user.status }
      if (typeof b.name === 'string' && b.name.trim()) user.name = b.name.trim()
      if ('roleId' in b) {
        const role = roles.find((r) => r.id === str(b.roleId))
        if (!role) throw new ApiError(400, 'VALIDATION', 'Unknown role')
        user.roleId = role.id
      }
      if ('roleIds' in b) {
        if (!Array.isArray(b.roleIds)) throw new ApiError(400, 'VALIDATION', 'roleIds must be a list')
        const ids = b.roleIds as string[]
        if (ids.some((id) => !roles.some((r) => r.id === id))) {
          throw new ApiError(400, 'VALIDATION', 'Unknown role')
        }
        // The primary is implied, never stored twice — same rule as the server.
        user.extraRoleIds = ids.filter((id) => id !== user.roleId)
      }
      if ('status' in b) {
        if (b.status !== 'active' && b.status !== 'deactivated') {
          throw new ApiError(400, 'VALIDATION', 'Status must be "active" or "deactivated"')
        }
        user.status = b.status
      }
      if ('details' in b) {
        user.details =
          b.details && typeof b.details === 'object' && !Array.isArray(b.details)
            ? (b.details as Record<string, string>)
            : null
      }
      pushAudit('user.update', 'user', user.id, before, {
        name: user.name,
        roleId: user.roleId,
        status: user.status,
      })
      return { ok: true }
    }
  }

  /* ---- Roles (B6) ---- */
  if (seg[0] === 'roles') {
    if (seg.length === 1 && method === 'GET') {
      return clone({ roles })
    }

    if (seg.length === 1 && method === 'POST') {
      const name = str(b.name)
      if (!name) throw new ApiError(400, 'VALIDATION', 'Role name is required')
      const clash = roles.find((r) => r.name.toLowerCase() === name.toLowerCase())
      if (clash) {
        throw new ApiError(
          409,
          'CONFLICT',
          clash.isCore
            ? `"${clash.name}" is a reserved core role name`
            : `A role named "${clash.name}" already exists`,
        )
      }
      const raw =
        b.permissions && typeof b.permissions === 'object' && !Array.isArray(b.permissions)
          ? (b.permissions as Record<string, unknown>)
          : {}
      const permissions: Record<string, RolePermissionLevel> = {}
      for (const [code, level] of Object.entries(raw)) {
        if (!MODULE_CODES.includes(code)) {
          throw new ApiError(400, 'VALIDATION', `Unknown module code: ${code}`)
        }
        if (!PERMISSION_LEVELS.includes(level as RolePermissionLevel)) {
          throw new ApiError(400, 'VALIDATION', `Unknown permission level for ${code}: ${String(level)}`)
        }
        if (level !== 'none') permissions[code] = level as RolePermissionLevel
      }
      const role: Role = { id: nextId('rol'), name, isCore: false, permissions }
      roles.push(role)
      pushAudit('role.create', 'role', role.id, null, { name, permissions })
      return { id: role.id }
    }
  }

  /* ---- Audit log (B6) ---- */
  if (seg[0] === 'audit-log' && method === 'GET') {
    const entity = (params.get('entity') ?? '').trim()
    const entries = entity ? auditEntries.filter((e) => e.entity === entity) : auditEntries
    return clone({ entries })
  }

  /* ---- CRM contacts (B6) ---- */
  if (seg[0] === 'contacts') {
    if (method === 'GET') {
      const entityType = params.get('entityType')
      const entityId = params.get('entityId')
      let list = contacts
      if (entityType) list = list.filter((c) => c.entityType === entityType)
      if (entityId) list = list.filter((c) => c.entityId === entityId)
      return clone({ contacts: list })
    }
    if (method === 'POST') {
      const entityType = parseEntityType(b.entityType)
      const entityId = str(b.entityId)
      const name = str(b.name)
      if (!entityType) {
        throw new ApiError(400, 'VALIDATION', 'entityType must be "channel", "store" or "vendor"')
      }
      if (!entityId) throw new ApiError(400, 'VALIDATION', 'Pick the channel, store or vendor')
      if (!name) throw new ApiError(400, 'VALIDATION', 'Contact name is required')
      const contact: CrmContact = {
        id: nextId('cnt'),
        entityType,
        entityId,
        name,
        roleTitle: str(b.roleTitle),
        phone: str(b.phone),
        email: str(b.email),
        notes: str(b.notes),
      }
      contacts.push(contact)
      return { id: contact.id }
    }
  }

  /* ---- CRM notes & reminders (B6) ---- */
  if (seg[0] === 'crm') {
    if (seg[1] === 'notes') {
      if (method === 'GET') {
        const entityType = params.get('entityType')
        const entityId = params.get('entityId')
        let list = crmNotes
        if (entityType) list = list.filter((n) => n.entityType === entityType)
        if (entityId) list = list.filter((n) => n.entityId === entityId)
        // Numeric compare — timestamps mix Z and +05:30 offsets.
        return clone({
          notes: [...list].sort(
            (a, b2) => new Date(b2.createdAt).getTime() - new Date(a.createdAt).getTime(),
          ),
        })
      }
      if (method === 'POST') {
        const entityType = parseEntityType(b.entityType)
        const entityId = str(b.entityId)
        const noteBody = str(b.body)
        if (!entityType) {
          throw new ApiError(400, 'VALIDATION', 'entityType must be "channel", "store" or "vendor"')
        }
        if (!entityId) throw new ApiError(400, 'VALIDATION', 'Pick the channel, store or vendor')
        if (!noteBody) throw new ApiError(400, 'VALIDATION', 'Write the note first')
        const note: CrmNote = {
          id: nextId('nte'),
          entityType,
          entityId,
          body: noteBody,
          authorName: 'Admin',
          createdAt: new Date().toISOString(),
        }
        crmNotes.push(note)
        return { id: note.id }
      }
    }

    if (seg[1] === 'reminders') {
      if (seg.length === 2 && method === 'GET') {
        let list = reminders
        if (params.get('open') === '1') list = list.filter((r) => r.status === 'open')
        // Open first, then by due time (numeric — offsets vary).
        return clone({
          reminders: list
            .map(publicReminder)
            .sort(
              (a, b2) =>
                Number(a.status === 'done') - Number(b2.status === 'done') ||
                new Date(a.dueAt).getTime() - new Date(b2.dueAt).getTime(),
            ),
        })
      }

      if (seg.length === 2 && method === 'POST') {
        const entityType = parseEntityType(b.entityType)
        const entityId = str(b.entityId)
        const title = str(b.title)
        const dueAt = str(b.dueAt)
        if (!entityType) {
          throw new ApiError(400, 'VALIDATION', 'entityType must be "channel", "store" or "vendor"')
        }
        if (!entityId) throw new ApiError(400, 'VALIDATION', 'Pick the channel, store or vendor')
        if (!title) throw new ApiError(400, 'VALIDATION', 'Reminder title is required')
        if (!dueAt || Number.isNaN(new Date(dueAt).getTime())) {
          throw new ApiError(400, 'VALIDATION', 'Due date must be an ISO timestamp')
        }
        const assigneeId = str(b.assigneeId) || 'usr_rajesh'
        if (!appUsers.some((u) => u.id === assigneeId)) {
          throw new ApiError(400, 'VALIDATION', 'Unknown assignee')
        }
        const reminder: MockReminder = {
          id: nextId('rem'),
          entityType,
          entityId,
          title,
          dueAt,
          assigneeId,
          status: 'open',
        }
        reminders.push(reminder)
        return { id: reminder.id }
      }

      if (seg.length === 3 && method === 'PATCH') {
        const reminder = reminders.find((r) => r.id === seg[2])
        if (!reminder) throw new ApiError(404, 'NOT_FOUND', 'Reminder not found')
        if (b.status !== 'done' && b.status !== 'open') {
          throw new ApiError(400, 'VALIDATION', 'Status must be "done" or "open"')
        }
        reminder.status = b.status
        return { ok: true }
      }
    }
  }

  /* ---- Tenant settings (M17 / TEN) ---- */
  if (seg[0] === 'tenant' && seg[1] === 'branding') {
    if (seg.length === 2 && method === 'GET') {
      return clone({ branding: tenantBranding })
    }
    if (seg.length === 2 && method === 'PUT') {
      const name = str(b.business_name).trim()
      if (!name) throw new ApiError(400, 'VALIDATION', 'Business name is required')
      Object.assign(tenantBranding, b, { business_name: name })
      if (!tenantBranding.primary_color) tenantBranding.primary_color = '#0F6E56'
      pushAudit('tenant.branding_updated', 'tenant', 'tenant', null, { business_name: name })
      return clone({ branding: tenantBranding })
    }
  }

  if (seg[0] === 'tenant' && seg[1] === 'config') {
    if (seg.length === 2 && method === 'GET') {
      return clone({ config: tenantConfig })
    }
    if (seg.length === 2 && method === 'PUT') {
      if (b.purchase_formula && b.purchase_formula !== 'additive' && b.purchase_formula !== 'yield') {
        throw new ApiError(400, 'VALIDATION', 'Purchase formula must be "additive" or "yield"')
      }
      const window = b.wastage_window_days
      if (typeof window === 'number' && window !== 0 && (window < 7 || window > 90)) {
        throw new ApiError(400, 'VALIDATION', 'Wastage window must be between 7 and 90 days')
      }
      const rtv = b.rtv_window_days
      if (typeof rtv === 'number' && rtv !== 0 && rtv < 1) {
        throw new ApiError(400, 'VALIDATION', 'RTV window must be at least 1 day')
      }
      Object.assign(tenantConfig, b)
      if (!tenantConfig.purchase_formula) tenantConfig.purchase_formula = 'additive'
      pushAudit('tenant.config_updated', 'tenant', 'tenant', null, {
        purchase_formula: tenantConfig.purchase_formula,
      })
      return clone({ config: tenantConfig })
    }
  }

  if (seg[0] === 'tenant' && seg[1] === 'usage' && seg.length === 2 && method === 'GET') {
    // Per-tenant usage snapshot (FR-TEN-07). Users are live from the mock
    // directory; the remaining figures are representative demo values.
    return {
      users: appUsers.length,
      documentsToday: 14,
      storageFiles: 23,
      storageBytes: 48_234_496,
    }
  }

  if (seg[0] === 'gradings' && seg.length === 1 && method === 'GET') {
    // Web monitoring view of mobile-entered grading (FR-GRD): the day's records
    // plus each item's learned wastage %. The demo has records for "today".
    const date = params.get('date') ?? isoDateLocal()
    const today = isoDateLocal()
    const gradings =
      date === today
        ? [
            { id: 'grd_1', itemId: 'itm_apple', nameEn: 'Apple Shimla', nameHi: 'seb', inspected: '120', gradeA: '96', gradeB: '18', reject: '6', yieldPct: '95', learnedPct: '7.5', hasVideo: true, grader: 'Sunita Devi', status: 'active', gradedAt: `${today}T06:40:00Z` },
            { id: 'grd_2', itemId: 'itm_tomato', nameEn: 'Tomato hybrid', nameHi: 'tamatar', inspected: '80', gradeA: '60', gradeB: '15', reject: '5', yieldPct: '93.75', learnedPct: '11.2', hasVideo: true, grader: 'Ravi Kumar', status: 'active', gradedAt: `${today}T07:05:00Z` },
            { id: 'grd_3', itemId: 'itm_okra', nameEn: 'Okra', nameHi: 'bhindi', inspected: '40', gradeA: '34', gradeB: '6', reject: '0', yieldPct: '100', learnedPct: null, hasVideo: false, grader: 'Sunita Devi', status: 'active', gradedAt: `${today}T07:20:00Z` },
          ]
        : []
    return clone({ date, gradings })
  }
  if (seg[0] === 'jobs' && seg[1] === 'wastage-learn' && method === 'POST') {
    return { ok: true, itemsUpdated: 2 }
  }

  throw new ApiError(404, 'NOT_FOUND', `No mock handler for ${method} ${url.pathname}`)
}
