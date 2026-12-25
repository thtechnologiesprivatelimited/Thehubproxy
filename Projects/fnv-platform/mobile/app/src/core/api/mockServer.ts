import { qtyOf, round2, round3 } from '../util/number';
import { todayISO } from '../util/date';
import type {
  BoardWorker,
  Channel,
  Dispatch,
  GateReasonCode,
  Item,
  LabelPayload,
  LabelSymbology,
  PackGrade,
  PackingWorker,
  ProgressRow,
  Purchase,
  PurchaseLine,
  RateStatus,
  SegregationStore,
  StockCurrentRow,
  StockGrade,
  StockIn,
  TripLine,
  Vendor,
  WorkOrder,
  WorkOrderLine,
} from './contracts';
import { crateKgOf } from './contracts';
import { isOpenForPacking } from '../../features/packing/lineStatus';
import type { ApiResponse, HttpMethod } from './client';

/**
 * Thin in-memory stand-in for the backend so the whole B3 flow demos in
 * Expo Go without a server. Active whenever mock auth is active (see
 * repository.ts): client.ts consults handleMockRequest() first and only
 * falls through to the network for paths the mock does not know.
 */

/** Mirrors the mock-auth switch: mock API unless EXPO_PUBLIC_MOCK_AUTH=0. */
export function isMockApiEnabled(): boolean {
  return process.env.EXPO_PUBLIC_MOCK_AUTH !== '0';
}

const LATENCY_MS = 120;

interface MockPurchase extends Purchase {
  vendorId: string;
  fulfilmentDate: string;
}

interface MockStockIn extends StockIn {
  fulfilmentDate: string;
  purchaseLineId?: string;
}

interface MockWorkOrder extends WorkOrder {
  date: string;
}

/** Per-line label config merged with live line data to build LabelPayload. */
interface MockLabelConfig {
  symbology: LabelSymbology;
  channelCode: string;
  channel: string;
  packSize: string;
  price?: number;
  footer?: string;
}

interface MockPrintJob {
  id: string;
  lineId: string;
  count: number;
  status: 'created' | 'printed' | 'failed';
  reprintOfId?: string;
}

interface MockSegregationStore extends SegregationStore {
  date: string;
}

/** The mock always carries storeId; the wire type keeps it optional. */
interface MockTripLine extends TripLine {
  storeId: string;
  received: boolean;
}

interface MockDispatch extends Dispatch {
  date: string;
  lines: MockTripLine[];
  /** Request #10: stamped by the driver, not derived from the confirmation. */
  departedAt?: string | null;
  returnedAt?: string | null;
}

interface MockReceiving {
  id: string;
  dispatchId: string;
  storeId: string;
  acknowledgmentRef: string;
}

interface MockState {
  vendors: Vendor[];
  items: Item[];
  /** Request #4: which vendors supply which item. Empty = every vendor offered. */
  itemVendors: { itemId: string; vendorId: string }[];
  /** Required kg per itemId for the demo day. */
  required: Record<string, number>;
  purchases: MockPurchase[];
  stockIns: MockStockIn[];
  channels: Channel[];
  packingWorkers: PackingWorker[];
  workOrders: MockWorkOrder[];
  labelConfigs: Record<string, MockLabelConfig>;
  printJobs: MockPrintJob[];
  segregation: MockSegregationStore[];
  dispatches: MockDispatch[];
  drivers: { userId: string; name: string; phone: string; licenseNumber: string; licenseExpiry: string }[];
  receivings: MockReceiving[];
  /** Total kg already returned per dispatch line (gate rejections + RTV notes). */
  returnedByLine: Record<string, number>;
  /** Outstanding returnable assets per storeId. */
  crateBalances: Record<string, Record<'crate' | 'insulated_box', number>>;
  /** Crates we still owe back to each vendor (mandi-side, FR-CRT-06). */
  vendorCrateBalances: Record<string, Record<'crate' | 'insulated_box', number>>;
  /** On-hand kg per itemId per grade (numbers here; serialized to decimal strings on the wire). */
  stockByGrade: Record<string, Partial<Record<StockGrade, number>>>;
  seq: number;
}

function seedState(): MockState {
  const date = todayISO();
  const vendors: Vendor[] = [
    { id: 'v-1', name: 'Ramesh Traders', type: 'commission_agent', phone: '9800000001', balance: 12500 },
    { id: 'v-2', name: 'Mahalaxmi Fruits & Veg', type: 'wholesaler', phone: '9800000002', balance: -2400 },
    { id: 'v-3', name: 'Kisan Direct', type: 'farmer', phone: '9800000003', balance: 0 },
  ];
  const items: Item[] = [
    { id: 'i-1', productCode: 'TOM', nameEn: 'Tomato', nameHi: 'टमाटर', baseUom: 'kg', crateKg: 2,
      category: 'Vegetable', uomConversions: { crate: 2 } },
    { id: 'i-2', productCode: 'ONI', nameEn: 'Onion', nameHi: 'प्याज़', baseUom: 'kg', crateKg: 2,
      // A vendor sells onion by the sack; the buying list asks for kilos.
      category: 'Vegetable', uomConversions: { crate: 2, sack: 25, bag: 5 } },
    { id: 'i-3', productCode: 'POT', nameEn: 'Potato', nameHi: 'आलू', baseUom: 'kg', crateKg: 2,
      category: 'Vegetable' },
    { id: 'i-4', productCode: 'OKR', nameEn: 'Okra', nameHi: 'भिंडी', baseUom: 'kg', crateKg: 1.5,
      category: 'Vegetable' },
    // Deliberately NOT kg. Every seeded item used to be weighed, so offline a
    // screen that printed "kg" after any number looked correct — which is how
    // hardcoded kg labels reached real avocados. Anything that shows a
    // quantity should be checked against this item too.
    // A second category as well as a second unit: with everything filed under
    // "Vegetable" a category filter looks like it works while never actually
    // removing a row.
    { id: 'i-5', productCode: 'AVO', nameEn: 'Avocado', nameHi: 'एवोकाडो', baseUom: 'piece',
      crateKg: null, category: 'Fruit', uomConversions: { tray: 20 } },
  ];
  const purchases: MockPurchase[] = [
    {
      id: 'p-1',
      vendorId: 'v-1',
      vendorName: 'Ramesh Traders',
      paymentStatus: 'credit',
      status: 'placed',
      fulfilmentDate: date,
      lines: [
        {
          id: 'l-1', itemId: 'i-1', nameEn: 'Tomato', nameHi: 'टमाटर',
          qty: 120, rate: 18, rateStatus: 'final', cratesTaken: 5, stockInId: 's-1',
        },
        {
          id: 'l-2', itemId: 'i-2', nameEn: 'Onion', nameHi: 'प्याज़',
          qty: 80, rate: 22, rateStatus: 'provisional', cratesTaken: 4, stockInId: null,
        },
      ],
    },
    {
      id: 'p-2',
      vendorId: 'v-2',
      vendorName: 'Mahalaxmi Fruits & Veg',
      paymentStatus: 'paid',
      status: 'placed',
      fulfilmentDate: date,
      lines: [
        {
          id: 'l-3', itemId: 'i-3', nameEn: 'Potato', nameHi: 'आलू',
          qty: 150, rate: 14, rateStatus: 'final', cratesTaken: 6, stockInId: 's-2',
        },
      ],
    },
  ];
  const stockIns: MockStockIn[] = [
    {
      id: 's-1', itemId: 'i-1', nameEn: 'Tomato', nameHi: 'टमाटर', vendorName: 'Ramesh Traders',
      qty: 120, rate: 18, status: 'confirmed', graded: false, excessQty: 0,
      fulfilmentDate: date, purchaseLineId: 'l-1',
    },
    {
      id: 's-2', itemId: 'i-3', nameEn: 'Potato', nameHi: 'आलू', vendorName: 'Mahalaxmi Fruits & Veg',
      qty: 150, rate: 14, status: 'confirmed', graded: true, excessQty: 0,
      fulfilmentDate: date, purchaseLineId: 'l-3',
    },
  ];
  const channels: Channel[] = [
    {
      id: 'ch-1', name: 'Zepto', code: 'ZEP', idScheme: 'EAN13',
      adapterKey: 'zepto', activeFormatVersion: 1, status: 'active',
    },
    {
      id: 'ch-2', name: 'Mandi Bulk', code: 'BLK', idScheme: 'CODE128',
      adapterKey: 'generic', activeFormatVersion: 1, status: 'active',
    },
  ];
  const packingWorkers: PackingWorker[] = [
    { id: 'u-packer-1', name: 'Pooja Packer', role: 'packer' },
    { id: 'u-packer-2', name: 'Prakash Packer', role: 'packer' },
  ];
  // One work order for the canned packer (2222): one untouched line, one
  // partially packed. A second order makes Prakash at-risk on the board.
  const workOrders: MockWorkOrder[] = [
    {
      id: 'wo-1',
      assignedUserId: 'u-packer-1',
      assignedName: 'Pooja Packer',
      status: 'in_progress',
      date,
      lines: [
        {
          id: 'wol-1', itemId: 'i-1', nameEn: 'Tomato', nameHi: 'टमाटर', grade: 'A',
          targetQty: 40, packCount: 20, storeCode: 'ST-01', status: 'assigned', packedQty: 0,
          uomMode: 'kg', kgPerPack: null, unitsPerPack: null,
        },
        {
          id: 'wol-2', itemId: 'i-2', nameEn: 'Onion', nameHi: 'प्याज़', grade: 'B',
          targetQty: 30, packCount: 15, storeCode: 'ST-02', status: 'in_progress', packedQty: 18,
          uomMode: 'kg', kgPerPack: null, unitsPerPack: null,
        },
      ],
    },
    {
      id: 'wo-2',
      assignedUserId: 'u-packer-2',
      assignedName: 'Prakash Packer',
      status: 'in_progress',
      date,
      lines: [
        {
          id: 'wol-3', itemId: 'i-3', nameEn: 'Apple Royal Gala', nameHi: 'सेब रॉयल गाला', grade: 'A',
          targetQty: 1.8, packCount: 5, storeCode: 'ST-01', status: 'in_progress', packedQty: 0,
          uomMode: 'pack', kgPerPack: '0.36', unitsPerPack: 2,
        },
      ],
    },
  ];
  const labelConfigs: Record<string, MockLabelConfig> = {
    // Retail channel → EAN13 with an MRP; bulk lines → Code128.
    'wol-1': {
      symbology: 'EAN13', channelCode: '890123456789', channel: 'Zepto',
      packSize: '2 kg', price: 40, footer: 'FnV Warehouse',
    },
    'wol-2': {
      symbology: 'Code128', channelCode: 'FNV-ONI-B-ST02', channel: 'Mandi Bulk',
      packSize: '2 kg',
    },
    'wol-3': {
      symbology: 'Code128', channelCode: 'FNV-POT-A-ST01', channel: 'Mandi Bulk',
      packSize: '2 kg',
    },
  };
  const segregation: MockSegregationStore[] = [
    {
      storeId: 'st-1',
      storeCode: 'ST-01',
      channel: 'Zepto',
      complete: false,
      date,
      lines: [
        {
          id: 'sg-1', itemId: 'i-1', nameEn: 'Tomato', nameHi: 'टमाटर', baseUom: 'kg', grade: 'A',
          packedQty: 0, confirmedQty: 0, status: 'pending', poQty: 40, delta: -40,
        },
        {
          id: 'sg-2', itemId: 'i-3', nameEn: 'Potato', nameHi: 'आलू', baseUom: 'kg', grade: 'A',
          packedQty: 5, confirmedQty: 0, status: 'pending', poQty: 60, delta: -55,
        },
      ],
    },
    {
      storeId: 'st-2',
      storeCode: 'ST-02',
      channel: 'Mandi Bulk',
      complete: true,
      date,
      lines: [
        {
          id: 'sg-3', itemId: 'i-2', nameEn: 'Onion', nameHi: 'प्याज़', grade: 'B',
          packedQty: 18, confirmedQty: 18, status: 'confirmed', poQty: 18, delta: 0,
        },
      ],
    },
  ];
  // One confirmed trip for the canned driver (3333): 2 stores, 3 lines. The
  // real trip payload does not carry storeId yet; the mock provides it so the
  // receiving/RTV flows can POST a storeId (see TripLine.storeId).
  const dispatches: MockDispatch[] = [
    {
      id: 'd-1',
      driverUserId: 'u-driver-1',
      driverName: 'Deepak Driver',
      vehicleNumber: 'KA-05-AB-1234',
      status: 'confirmed',
      date,
      lines: [
        {
          id: 'dl-1', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Tomato', nameHi: 'टमाटर',
          grade: 'A', qty: 40, received: false,
        },
        {
          id: 'dl-2', storeId: 'st-1', storeCode: 'ST-01', nameEn: 'Potato', nameHi: 'आलू',
          grade: 'A', qty: 60, received: false,
        },
        {
          id: 'dl-3', storeId: 'st-2', storeCode: 'ST-02', nameEn: 'Onion', nameHi: 'प्याज़',
          grade: 'B', qty: 18, received: false,
        },
      ],
    },
  ];
  return {
    vendors,
    items,
    // Two of the four demo items have a curated supplier, so the buy screen
    // demonstrates both the filtered case and the no-assignment fallback.
    itemVendors: [
      { itemId: 'i-1', vendorId: vendors[0]?.id ?? '' },
      { itemId: 'i-2', vendorId: vendors[0]?.id ?? '' },
    ],
    required: { 'i-1': 200, 'i-2': 150, 'i-3': 300, 'i-4': 80 },
    purchases,
    stockIns,
    channels,
    packingWorkers,
    workOrders,
    labelConfigs,
    printJobs: [],
    segregation,
    dispatches,
    drivers: [
      { userId: 'u-driver-1', name: 'Deepak Driver', phone: '3333', licenseNumber: 'DL-1234', licenseExpiry: '2030-01-01' },
    ],
    receivings: [],
    returnedByLine: {},
    // ST-01 has 10 crates + 4 insulated boxes outstanding; ST-02 a few less.
    crateBalances: {
      'st-1': { crate: 10, insulated_box: 4 },
      'st-2': { crate: 6, insulated_box: 2 },
    },
    // Empty crates still owed back to vendors from earlier procurement.
    vendorCrateBalances: {
      'v-1': { crate: 40, insulated_box: 6 },
      'v-2': { crate: 15, insulated_box: 0 },
      'v-3': { crate: 0, insulated_box: 0 },
    },
    // On-hand balances the field supervisor counts against. Tomato has all
    // three grades; onion/potato a subset — so the grade picker shows "—" for
    // grades an item has no stock in.
    stockByGrade: {
      'i-1': { A: 100, B: 40, U: 12 },
      'i-2': { A: 80, U: 6 },
      'i-3': { A: 150, B: 20 },
    },
    seq: 100,
  };
}

let state = seedState();

/** Test/dev hook: restores the seeded fixtures. */
export function resetMockState(): void {
  state = seedState();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextId(prefix: string): string {
  state.seq += 1;
  return `${prefix}-${state.seq}`;
}

function ok(data: unknown, status = 200): ApiResponse {
  return { ok: true, status, data };
}

function fail(status: number, error: string): ApiResponse {
  return { ok: false, status, error, data: { error } };
}

function parseQuery(raw: string | undefined): Record<string, string> {
  const query: Record<string, string> = {};
  if (!raw) return query;
  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const [key, value = ''] = pair.split('=');
    query[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  return query;
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Parse a decimal field that the app sends as a STRING (the backend's `dec`
 * columns are JSON strings, so submit paths stringify quantities). Accepts a
 * real number too, so mock unit tests that pass numbers keep working.
 */
function decNum(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * Products this demo also orders BY COUNT, on top of their weight requirement.
 *
 * One product bought in two units is the case the grouped buying card exists
 * for (ADR 0007 rev 2) — and without one here the demo could only ever show the
 * single-unit path, so the grouping would go unseen until real data hit it.
 */
const countRequired: Record<string, number> = { 'i-2': 12 };

function progressFor(date: string): ProgressRow[] {
  const purchased: Record<string, number> = {};
  for (const purchase of state.purchases) {
    if (purchase.fulfilmentDate !== date) continue;
    for (const line of purchase.lines) {
      purchased[line.itemId] = (purchased[line.itemId] ?? 0) + line.qty;
    }
  }
  const out: ProgressRow[] = [];
  for (const item of state.items) {
    if (state.required[item.id] === undefined) continue;
    const required = state.required[item.id];
    const got = round2(purchased[item.id] ?? 0);
    out.push({
      itemId: item.id,
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      baseUom: 'kg',
      required,
      purchased: got,
      remaining: Math.max(0, round2(required - got)),
    });
    // A second line for the same product, in the unit that channel counts in.
    // Deliberately NOT merged with the kg line: they are two errands.
    const byCount = countRequired[item.id];
    if (byCount !== undefined) {
      out.push({
        itemId: item.id,
        nameEn: item.nameEn,
        nameHi: item.nameHi,
        baseUom: 'piece',
        required: byCount,
        purchased: 0,
        remaining: byCount,
      });
    }
  }
  return out;
}

function createPurchase(body: Record<string, unknown>): ApiResponse {
  const vendor = state.vendors.find((v) => v.id === body.vendorId);
  if (!vendor) return fail(400, 'Unknown vendor');
  const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
  if (rawLines.length === 0) return fail(400, 'At least one line is required');

  const lines: PurchaseLine[] = [];
  let total = 0;
  for (const raw of rawLines) {
    const item = state.items.find((i) => i.id === raw.itemId);
    const qty = num(raw.qty);
    const rate = num(raw.rate);
    if (!item || qty === undefined || rate === undefined) {
      return fail(400, 'Invalid purchase line');
    }
    total += qty * rate;
    lines.push({
      id: nextId('l'),
      itemId: item.id,
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      qty,
      rate,
      rateStatus: (raw.rateStatus as RateStatus) === 'provisional' ? 'provisional' : 'final',
      cratesTaken: num(raw.cratesTaken) ?? 0,
      stockInId: null,
    });
  }

  const payment = body.payment ? asRecord(body.payment) : undefined;
  const paymentStatus = payment ? (payment.kind === 'full' ? 'paid' : 'partial') : 'credit';
  const purchase: MockPurchase = {
    id: nextId('p'),
    vendorId: vendor.id,
    vendorName: vendor.name,
    paymentStatus,
    status: 'placed',
    fulfilmentDate: typeof body.fulfilmentDate === 'string' ? body.fulfilmentDate : todayISO(),
    lines,
  };
  state.purchases.push(purchase);
  return ok({ id: purchase.id, total: round2(total), paymentStatus }, 201);
}

function createStockIn(body: Record<string, unknown>): ApiResponse {
  const item = state.items.find((i) => i.id === body.itemId);
  if (!item) return fail(400, 'Unknown item');
  const vendor = state.vendors.find((v) => v.id === body.vendorId);
  const rate = num(body.rate);
  if (rate === undefined) return fail(400, 'Rate is required');

  let netQty = num(body.netQty);
  if (netQty === undefined) {
    const grossQty = num(body.grossQty);
    const crateCount = num(body.crateCount);
    if (grossQty === undefined || crateCount === undefined) {
      return fail(400, 'Provide grossQty + crateCount or netQty');
    }
    // crateKgOf, not item.crateKg: the real API sends a decimal string or
    // null here, and only the mock sends a plain number.
    netQty = round2(grossQty - crateCount * crateKgOf(item));
  }
  if (netQty <= 0) return fail(400, 'Net quantity must be greater than zero');

  const purchaseLineId = typeof body.purchaseLineId === 'string' ? body.purchaseLineId : undefined;
  let excessQty = 0;
  if (purchaseLineId) {
    for (const purchase of state.purchases) {
      const line = purchase.lines.find((l) => l.id === purchaseLineId);
      if (line) excessQty = Math.max(0, round2(netQty - line.qty));
    }
  }

  const stockIn: MockStockIn = {
    id: nextId('s'),
    itemId: item.id,
    nameEn: item.nameEn,
    nameHi: item.nameHi,
    vendorName: vendor?.name ?? 'Unknown vendor',
    qty: netQty,
    rate,
    status: 'received',
    graded: false,
    excessQty,
    fulfilmentDate: typeof body.fulfilmentDate === 'string' ? body.fulfilmentDate : todayISO(),
    purchaseLineId,
  };
  state.stockIns.push(stockIn);
  return ok({ id: stockIn.id, netQty, excessQty }, 201);
}

function confirmStockIn(id: string): ApiResponse {
  const stockIn = state.stockIns.find((s) => s.id === id);
  if (!stockIn) return fail(404, 'Stock-in not found');
  stockIn.status = 'confirmed';
  if (stockIn.purchaseLineId) {
    for (const purchase of state.purchases) {
      const line = purchase.lines.find((l) => l.id === stockIn.purchaseLineId);
      if (line) line.stockInId = stockIn.id;
    }
  }
  return ok({ khataCredit: round2(qtyOf(stockIn.qty) * qtyOf(stockIn.rate)), excessQty: stockIn.excessQty });
}

function createGrading(body: Record<string, unknown>): ApiResponse {
  const stockIn = state.stockIns.find((s) => s.id === body.stockInId);
  if (!stockIn) return fail(404, 'Stock-in not found');
  const gradeA = num(body.gradeA);
  const gradeB = num(body.gradeB);
  const reject = num(body.reject);
  if (gradeA === undefined || gradeB === undefined || reject === undefined) {
    return fail(400, 'gradeA, gradeB and reject are required numbers');
  }
  // EXACT, at 3 decimals — matching the real server. The mock used to allow
  // ±0.01, so a split the API would reject passed offline.
  const sum = round3(gradeA + gradeB + reject);
  if (sum !== round3(qtyOf(stockIn.qty))) {
    return fail(400, `Grades must sum to ${stockIn.qty} kg (got ${sum} kg)`);
  }
  if (reject > 0 && typeof body.videoMediaId !== 'string') {
    return fail(400, 'Video proof is required when reject > 0');
  }
  stockIn.graded = true;
  return ok({ id: nextId('g') }, 201);
}

// ---- Stock count (physical count / variance) ----

const COUNT_GRADES: StockGrade[] = ['A', 'B', 'U'];

/** Live on-hand list: per-grade balances (as decimal strings) + total per item. */
function stockCurrent(): ApiResponse {
  const stock: StockCurrentRow[] = state.items
    .filter((item) => state.stockByGrade[item.id] !== undefined)
    .map((item) => {
      const balances = state.stockByGrade[item.id] ?? {};
      const byGrade: Record<string, string> = {};
      let total = 0;
      for (const grade of COUNT_GRADES) {
        const qty = balances[grade];
        if (qty !== undefined) {
          byGrade[grade] = String(round2(qty));
          total += qty;
        }
      }
      return {
        itemId: item.id,
        nameEn: item.nameEn,
        nameHi: item.nameHi,
        baseUom: item.baseUom,
        // Both mirror what stk.currentStock now returns. The mock is where UI
        // drift starts in this codebase, so a field the screen reads must exist
        // here too or the offline build quietly loses the filter and the unit
        // picker while every test still passes.
        category: item.category,
        uomConversions: item.uomConversions,
        byGrade,
        total: String(round2(total)),
      };
    });
  return ok({ stock });
}

/**
 * Books a physical count for one item+grade: reads the current system qty from
 * stockByGrade, computes variance (counted − system), overwrites the balance
 * with the counted value, and returns everything as decimal strings.
 */
function createStockCount(body: Record<string, unknown>): ApiResponse {
  const item = state.items.find((i) => i.id === body.itemId);
  if (!item) return fail(400, 'Unknown item');
  const grade = COUNT_GRADES.includes(body.grade as StockGrade) ? (body.grade as StockGrade) : null;
  if (!grade) return fail(400, 'grade must be A, B or U');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return fail(400, 'reason is required');
  // countedQty arrives as a decimal string per the contract.
  const countedQty = num(Number(body.countedQty));
  if (countedQty === undefined || countedQty < 0) {
    return fail(400, 'countedQty must be a non-negative number');
  }

  const balances = state.stockByGrade[item.id] ?? (state.stockByGrade[item.id] = {});
  const systemQty = round2(balances[grade] ?? 0);
  const counted = round2(countedQty);
  const variance = round2(counted - systemQty);
  balances[grade] = counted;

  return ok(
    {
      id: nextId('sc'),
      grade,
      systemQty: String(systemQty),
      countedQty: String(counted),
      variance: String(variance),
      newQty: String(counted),
    },
    201,
  );
}

// ---- B4 packing / printing / segregation ----

function findWorkOrderLine(lineId: string): { order: MockWorkOrder; line: WorkOrderLine } | null {
  for (const order of state.workOrders) {
    const line = order.lines.find((l) => l.id === lineId);
    if (line) return { order, line };
  }
  return null;
}

/**
 * Mirrors the backend: packing books good qty onto the line and forwards it
 * to the destination store's segregation line (created on first pack).
 */
function applyPackingToSegregation(order: MockWorkOrder, line: WorkOrderLine, goodQty: number): void {
  if (!line.storeCode) return; // Store allotment happens in the admin panel.
  const store = state.segregation.find(
    (s) => s.storeCode === line.storeCode && s.date === order.date,
  );
  if (!store) return;
  let segLine = store.lines.find((l) => l.itemId === line.itemId && l.grade === line.grade);
  if (!segLine) {
    segLine = {
      id: nextId('sg'),
      itemId: line.itemId,
      nameEn: line.nameEn,
      nameHi: line.nameHi,
      grade: line.grade,
      packedQty: 0,
      confirmedQty: 0,
      status: 'pending',
      poQty: line.targetQty,
      delta: -line.targetQty,
    };
    store.lines.push(segLine);
  }
  segLine.packedQty = round2(qtyOf(segLine.packedQty) + goodQty);
  segLine.delta = round2(qtyOf(segLine.packedQty) - qtyOf(segLine.poQty));
}

function createPacking(lineId: string, body: Record<string, unknown>): ApiResponse {
  const found = findWorkOrderLine(lineId);
  if (!found) return fail(404, 'Work order line not found');
  const { order, line } = found;

  const inputQty = decNum(body.inputQty);
  const goodQty = decNum(body.goodQty);
  const packsProduced = num(body.packsProduced);
  const wastageQty = decNum(body.wastageQty);
  const shortageQty = decNum(body.shortageQty);
  if (
    inputQty === undefined || goodQty === undefined || packsProduced === undefined ||
    wastageQty === undefined || shortageQty === undefined
  ) {
    return fail(400, 'inputQty, goodQty, packsProduced, wastageQty and shortageQty are required numbers');
  }
  const sum = round2(goodQty + wastageQty + shortageQty);
  if (Math.abs(sum - inputQty) > 0.01) {
    return fail(400, `Good + wastage + shortage must sum to ${inputQty} kg (got ${sum} kg)`);
  }
  if (wastageQty > 0 && typeof body.reasonCode !== 'string') {
    return fail(400, 'reasonCode is required when wastage > 0');
  }
  if (shortageQty > 0 && typeof body.shortageReasonCode !== 'string') {
    return fail(400, 'shortageReasonCode is required when shortage > 0');
  }

  line.packedQty = round2(line.packedQty + goodQty);
  line.status = line.packedQty >= line.targetQty ? 'packed' : 'in_progress';
  // 'done', not 'completed' — see WorkOrderStatus. And "no line still needs a
  // packer", because a store-assigned line moves past `packed` to `segregated`
  // in the same step, exactly as the real backend does it.
  order.status = order.lines.some((l) => isOpenForPacking(l.status)) ? 'in_progress' : 'done';
  applyPackingToSegregation(order, line, goodQty);

  return ok({ id: nextId('pk'), lineStatus: line.status }, 201);
}

// reopenPackingLine mirrors the backend reopen: a packed line is undone and
// returns to 'assigned' so it can be corrected and packed again.
function reopenPackingLine(lineId: string): ApiResponse {
  const found = findWorkOrderLine(lineId);
  if (!found) return fail(404, 'Work order line not found');
  const { order, line } = found;
  line.packedQty = 0;
  line.status = 'assigned';
  order.status = 'in_progress';
  return ok({ ok: true, lineStatus: 'assigned' });
}

function labelFor(lineId: string): ApiResponse {
  const found = findWorkOrderLine(lineId);
  if (!found) return fail(404, 'Work order line not found');
  const { order, line } = found;
  const config = state.labelConfigs[lineId] ?? {
    symbology: 'Code128' as LabelSymbology,
    channelCode: `FNV-${line.itemId}-${line.grade}`,
    channel: 'Mandi Bulk',
    packSize: '2 kg',
  };
  const label: LabelPayload = {
    itemName: line.nameEn,
    channelCode: config.channelCode,
    symbology: config.symbology,
    packSize: config.packSize,
    packDate: order.date,
    // A label without a store code is not a usable label, so fall back
    // rather than print an empty field onto a physical sticker.
    storeCode: line.storeCode ?? '',
    ...(config.price !== undefined ? { price: config.price } : {}),
    grade: line.grade,
    channel: config.channel,
    ...(config.footer ? { footer: config.footer } : {}),
    // Mirrors bar.go: DefaultCount is 1 and only the line's own pack count
    // overrides it (FR-BAR-04). A line with no pack count still prints one
    // label rather than none.
    defaultCount: line.packCount ?? 1,
  };
  return ok(label);
}

function createPrintJob(lineId: string, body: Record<string, unknown>): ApiResponse {
  const found = findWorkOrderLine(lineId);
  if (!found) return fail(404, 'Work order line not found');
  // `?? 1` and not `?? 0`: a null pack count used to fall through to the
  // `count <= 0` check, where `null <= 0` is true in JS, so asking to print a
  // label for a line without a pack count was rejected as "not greater than
  // zero" — a real print refused by a value nobody had entered.
  const count = num(body.count) ?? found.line.packCount ?? 1;
  if (count <= 0) return fail(400, 'count must be greater than zero');
  const job: MockPrintJob = {
    id: nextId('pj'),
    lineId,
    count,
    status: 'created',
    ...(typeof body.reprintOfId === 'string' ? { reprintOfId: body.reprintOfId } : {}),
  };
  state.printJobs.push(job);
  return ok({ id: job.id, count: job.count }, 201);
}

/** FR-BAR-07 trail, newest first — mirrors the backend's listPrintJobs shape. */
function listPrintJobs(lineId: string): ApiResponse {
  const jobs = state.printJobs
    .filter((j) => j.lineId === lineId)
    .slice()
    .reverse()
    .map((j) => ({
      id: j.id,
      count: j.count,
      status: j.status,
      templateVersion: 1,
      reprint: j.reprintOfId !== undefined,
      by: 'Demo Packer',
      at: new Date().toISOString(),
    }));
  return ok({ jobs });
}

function patchPrintJob(jobId: string, body: Record<string, unknown>): ApiResponse {
  const job = state.printJobs.find((j) => j.id === jobId);
  if (!job) return fail(404, 'Print job not found');
  if (body.status !== 'printed' && body.status !== 'failed') {
    return fail(400, 'status must be "printed" or "failed"');
  }
  job.status = body.status;
  return ok({ id: job.id, status: job.status });
}

/**
 * Mock of the supervisor Assign feed. The mock has no pooled/unbound orders, so
 * every open line is offered as assignable and, once assigned, carries the
 * packer it was handed to (mirroring the real endpoint enough to drive the UI).
 */
function assignableFor(date: string, query: Record<string, string>): ApiResponse {
  const category = query.category;
  const channel = query.channel;
  const sort = query.sort ?? 'az';
  let lines: Record<string, unknown>[] = [];
  for (const order of state.workOrders) {
    if (order.date !== date) continue;
    for (const line of order.lines) {
      if (!isOpenForPacking(line.status)) continue;
      const packerId = (line as { assignedPackerId?: string }).assignedPackerId ?? null;
      const itemCategory = state.items.find((it) => it.id === line.itemId)?.category ?? 'Vegetable';
      lines.push({
        lineId: line.id,
        workOrderId: order.id,
        itemName: line.nameEn,
        category: itemCategory,
        grade: line.grade,
        baseUom: line.uomMode === 'pack' ? 'piece' : 'kg',
        targetQty: String(line.targetQty),
        storeCode: line.storeCode ?? null,
        channelId: null,
        channelName: null,
        status: line.status,
        assignedPackerId: packerId,
        assignedPackerName: packerId
          ? (state.packingWorkers.find((w) => w.id === packerId)?.name ?? null)
          : null,
        woPackerId: packerId,
      });
    }
  }
  if (category) lines = lines.filter((l) => l.category === category);
  if (channel) lines = lines.filter((l) => l.channelId === channel);
  if (sort === 'qty') {
    lines.sort((a, b) => Number(b.targetQty) - Number(a.targetQty));
  } else if (sort === 'category') {
    lines.sort(
      (a, b) =>
        String(a.category).localeCompare(String(b.category)) ||
        String(a.itemName).localeCompare(String(b.itemName)),
    );
  } else {
    lines.sort((a, b) => String(a.itemName).localeCompare(String(b.itemName)));
  }
  return ok({ lines });
}

/** Mock of POST /packing/assign — stamp the chosen packer onto the lines. */
function assignMock(body: Record<string, unknown>): ApiResponse {
  const packerId = String(body.packerId ?? '');
  const lineIds = Array.isArray(body.lineIds) ? (body.lineIds as string[]) : [];
  let assigned = 0;
  for (const order of state.workOrders) {
    for (const line of order.lines) {
      if (lineIds.includes(line.id)) {
        (line as { assignedPackerId?: string }).assignedPackerId = packerId;
        assigned += 1;
      }
    }
  }
  return ok({ assigned });
}

function boardFor(date: string): BoardWorker[] {
  return state.packingWorkers.map((worker) => {
    let target = 0;
    let packed = 0;
    let openLines = 0;
    for (const order of state.workOrders) {
      if (order.assignedUserId !== worker.id || order.date !== date) continue;
      for (const line of order.lines) {
        target = round2(target + line.targetQty);
        packed = round2(packed + line.packedQty);
        if (isOpenForPacking(line.status)) openLines += 1;
      }
    }
    const atRisk = openLines > 0 && packed < target * 0.25;
    return { userId: worker.id, name: worker.name, target, packed, openLines, atRisk };
  });
}

/**
 * The distinct base units across the day's allotted items. A worker's target
 * sums across items, so the board may only put a unit on that total when this
 * has exactly one entry — mirrors what the backend's /packing/board returns.
 */
function boardBases(date: string): string[] {
  const bases = new Set<string>();
  for (const order of state.workOrders) {
    if (order.date !== date) continue;
    for (const line of order.lines) bases.add(baseUomOf(line.itemId));
  }
  return [...bases].sort();
}

function createWorkOrder(body: Record<string, unknown>): ApiResponse {
  const worker = state.packingWorkers.find((w) => w.id === body.assignedUserId);
  if (!worker) return fail(400, 'Unknown worker');
  const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
  if (rawLines.length === 0) return fail(400, 'At least one line is required');

  const lines: WorkOrderLine[] = [];
  for (const raw of rawLines) {
    const item = state.items.find((i) => i.id === raw.itemId);
    const targetQty = num(raw.targetQty);
    const packCount = num(raw.packCount);
    const grade: PackGrade = raw.grade === 'B' ? 'B' : 'A';
    if (!item || targetQty === undefined || targetQty <= 0 || packCount === undefined || packCount <= 0) {
      return fail(400, 'Invalid work order line');
    }
    const lineId = nextId('wol');
    const channel = state.channels.find((c) => c.id === raw.channelId);
    state.labelConfigs[lineId] = {
      symbology: 'Code128',
      channelCode: `FNV-${item.productCode}-${grade}`,
      channel: channel?.name ?? 'Mandi Bulk',
      packSize: '2 kg',
    };
    lines.push({
      id: lineId,
      itemId: item.id,
      nameEn: item.nameEn,
      nameHi: item.nameHi,
      grade,
      targetQty,
      packCount,
      // Store-scoped allotment happens in the admin panel (mobile v1 omits it).
      storeCode: '',
      status: 'assigned',
      packedQty: 0,
      uomMode: 'kg',
      kgPerPack: null,
      unitsPerPack: null,
    });
  }

  const order: MockWorkOrder = {
    id: nextId('wo'),
    assignedUserId: worker.id,
    assignedName: worker.name,
    status: 'assigned',
    date: typeof body.date === 'string' ? body.date : todayISO(),
    lines,
  };
  state.workOrders.push(order);
  return ok({ id: order.id }, 201);
}

function patchSegregationLine(lineId: string, body: Record<string, unknown>): ApiResponse {
  for (const store of state.segregation) {
    const line = store.lines.find((l) => l.id === lineId);
    if (!line) continue;
    // Empty body confirms at the packed quantity.
    line.confirmedQty = num(body.confirmedQty) ?? line.packedQty;
    line.status = 'confirmed';
    return ok({ id: line.id, confirmedQty: line.confirmedQty, status: line.status });
  }
  return fail(404, 'Segregation line not found');
}

function completeSegregationStore(storeId: string, body: Record<string, unknown>): ApiResponse {
  const store = state.segregation.find((s) => s.storeId === storeId);
  if (!store) return fail(404, 'Store not found');
  const pending = store.lines.filter((l) => l.status !== 'confirmed').length;
  const overrideReason = typeof body.overrideReason === 'string' ? body.overrideReason.trim() : '';
  if (pending > 0 && !overrideReason) {
    return fail(409, `${pending} line(s) pending confirmation — provide an override reason`);
  }
  store.complete = true;
  return ok({ storeId: store.storeId, complete: true });
}

// ---- B5 dispatch trips / receiving / returns ----

const GATE_REASONS: GateReasonCode[] = ['quality', 'late', 'no_space', 'other'];

function tripFor(dispatchId: string): ApiResponse {
  const dispatch = state.dispatches.find((d) => d.id === dispatchId);
  if (!dispatch) return fail(404, 'Dispatch not found');
  return ok({
    vehicleNumber: dispatch.vehicleNumber,
    status: dispatch.status,
    lines: dispatch.lines,
    departedAt: dispatch.departedAt ?? null,
    returnedAt: dispatch.returnedAt ?? null,
  });
}

/** Request #10: the driver stamps departure and return. */
function markTripTime(dispatchId: string, which: 'departed' | 'returned'): ApiResponse {
  const dispatch = state.dispatches.find((d) => d.id === dispatchId);
  if (!dispatch) return fail(404, 'Dispatch not found');
  if (dispatch.status !== 'confirmed') return fail(409, 'The trip has not been sent off yet');
  if (which === 'returned' && !dispatch.departedAt) {
    return fail(409, 'Mark the departure first');
  }
  const at = new Date().toISOString();
  if (which === 'departed') dispatch.departedAt = at;
  else dispatch.returnedAt = at;
  return ok({ ok: true });
}

function createReceiving(dispatchId: string, body: Record<string, unknown>): ApiResponse {
  const dispatch = state.dispatches.find((d) => d.id === dispatchId);
  if (!dispatch) return fail(404, 'Dispatch not found');
  const storeId = typeof body.storeId === 'string' ? body.storeId : '';
  if (!storeId) return fail(400, 'storeId is required');
  const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
  if (rawLines.length === 0) return fail(400, 'At least one line is required');

  let rtvNoteCreated = false;
  const touched: MockTripLine[] = [];
  const gateReturns: Array<[string, number]> = [];
  for (const raw of rawLines) {
    const line = dispatch.lines.find((l) => l.id === raw.dispatchLineId);
    if (!line || line.storeId !== storeId) return fail(400, 'Unknown dispatch line for store');
    if (line.received) return fail(409, `Line already received: ${line.nameEn}`);
    const accepted = num(raw.acceptedQty);
    const gateRejected = num(raw.gateRejectedQty);
    const notSent = num(raw.notSentQty);
    if (accepted === undefined || gateRejected === undefined || notSent === undefined) {
      return fail(400, 'acceptedQty, gateRejectedQty and notSentQty are required numbers');
    }
    const sum = round2(accepted + gateRejected + notSent);
    if (Math.abs(sum - line.qty) > 0.01) {
      return fail(
        400,
        `Accepted + gate-rejected + not-sent must sum to ${line.qty} kg (got ${sum} kg)`,
      );
    }
    if (gateRejected > 0) {
      if (!GATE_REASONS.includes(raw.gateReasonCode as GateReasonCode)) {
        return fail(400, 'gateReasonCode is required when gateRejectedQty > 0');
      }
      rtvNoteCreated = true;
      gateReturns.push([line.id, gateRejected]);
    }
    if (notSent > 0 && !GATE_REASONS.includes(raw.notSentReasonCode as GateReasonCode)) {
      return fail(400, 'notSentReasonCode is required when notSentQty > 0');
    }
    touched.push(line);
  }

  for (const line of touched) line.received = true;
  // Gate rejections come back on the truck: they count as already returned
  // for the later-damage over-return check.
  for (const [lineId, qty] of gateReturns) {
    state.returnedByLine[lineId] = round2((state.returnedByLine[lineId] ?? 0) + qty);
  }
  const receiving: MockReceiving = {
    id: nextId('rcv'),
    dispatchId,
    storeId,
    acknowledgmentRef: typeof body.acknowledgmentRef === 'string' ? body.acknowledgmentRef : '',
  };
  state.receivings.push(receiving);
  return ok({ receivingId: receiving.id, rtvNoteCreated }, 201);
}

function createRtvNote(dispatchId: string, body: Record<string, unknown>): ApiResponse {
  const dispatch = state.dispatches.find((d) => d.id === dispatchId);
  if (!dispatch) return fail(404, 'Dispatch not found');
  const storeId = typeof body.storeId === 'string' ? body.storeId : '';
  if (!storeId) return fail(400, 'storeId is required');
  const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
  if (rawLines.length === 0) return fail(400, 'At least one line is required');

  const returns: Array<[string, number]> = [];
  for (const raw of rawLines) {
    const line = dispatch.lines.find((l) => l.id === raw.dispatchLineId);
    if (!line || line.storeId !== storeId) return fail(400, 'Unknown dispatch line for store');
    const qty = num(raw.qty);
    if (qty === undefined || qty <= 0) return fail(400, 'qty must be greater than zero');
    if (typeof raw.reasonCode !== 'string' || !raw.reasonCode.trim()) {
      return fail(400, 'reasonCode is required');
    }
    const already = state.returnedByLine[line.id] ?? 0;
    if (round2(already + qty) - line.qty > 0.01) {
      return fail(
        409,
        `Cannot return ${qty} kg of ${line.nameEn}: dispatched ${line.qty} kg, already returned ${already} kg`,
      );
    }
    returns.push([line.id, qty]);
  }
  for (const [lineId, qty] of returns) {
    state.returnedByLine[lineId] = round2((state.returnedByLine[lineId] ?? 0) + qty);
  }
  return ok({ id: nextId('rtv') }, 201);
}

function crateBalancesReport(): ApiResponse {
  const vendors = state.vendors
    .map((v) => {
      const crates = state.vendorCrateBalances[v.id]?.crate ?? 0;
      return { vendorId: v.id, name: v.name, crates: String(crates), ageDays: crates > 0 ? 5 : 0 };
    })
    .filter((v) => Number(v.crates) > 0);
  const stores: Array<Record<string, unknown>> = [];
  for (const [storeId, bal] of Object.entries(state.crateBalances)) {
    for (const assetType of ['crate', 'insulated_box'] as const) {
      if (bal[assetType] > 0) {
        stores.push({ storeId, storeName: storeId, channel: '', assetType, outstanding: String(bal[assetType]) });
      }
    }
  }
  return ok({ vendors, stores });
}

function createVendorReturn(body: Record<string, unknown>): ApiResponse {
  const vendorId = typeof body.vendorId === 'string' ? body.vendorId : '';
  const balance = state.vendorCrateBalances[vendorId];
  if (!balance) return fail(404, 'Vendor not found');
  const assetType =
    body.assetType === 'crate' || body.assetType === 'insulated_box' ? body.assetType : null;
  if (!assetType) return fail(400, 'assetType must be "crate" or "insulated_box"');
  const count = num(body.count);
  if (count === undefined || count <= 0 || !Number.isInteger(count)) {
    return fail(400, 'count must be a positive integer');
  }
  const outstanding = balance[assetType];
  if (count > outstanding) {
    const label = assetType === 'crate' ? 'crate(s)' : 'insulated box(es)';
    return fail(409, `Only ${outstanding} ${label} outstanding for this vendor`);
  }
  balance[assetType] = outstanding - count;
  return ok({ ok: true, id: nextId('vr') }, 201);
}

function createStoreReturn(body: Record<string, unknown>): ApiResponse {
  const storeId = typeof body.storeId === 'string' ? body.storeId : '';
  const balance = state.crateBalances[storeId];
  if (!balance) return fail(404, 'Store not found');
  const assetType =
    body.assetType === 'crate' || body.assetType === 'insulated_box' ? body.assetType : null;
  if (!assetType) return fail(400, 'assetType must be "crate" or "insulated_box"');
  const count = num(body.count);
  if (count === undefined || count <= 0 || !Number.isInteger(count)) {
    return fail(400, 'count must be a positive integer');
  }
  const outstanding = balance[assetType];
  if (count > outstanding) {
    const label = assetType === 'crate' ? 'crate(s)' : 'insulated box(es)';
    return fail(409, `Only ${outstanding} ${label} outstanding for this store`);
  }
  balance[assetType] = outstanding - count;
  return ok({ id: nextId('cr') }, 201);
}

function toWireWorkOrder(order: MockWorkOrder): WorkOrder {
  const { date: _date, ...wire } = order;
  return {
    ...wire,
    lines: wire.lines.map((line) => ({
      ...line,
      category:
        (line as { category?: string }).category ??
        state.items.find((it) => it.id === line.itemId)?.category ??
        'Vegetable',
    })),
  };
}

function toWireDispatch(dispatch: MockDispatch): Dispatch {
  const { date: _date, ...wire } = dispatch;
  return wire;
}

function toWireSegregationStore(store: MockSegregationStore): SegregationStore {
  const { date: _date, ...wire } = store;
  // Derived here rather than stored, so it also covers the lines created on the
  // fly when a pack lands (see packInto) and cannot drift from the item.
  return {
    ...wire,
    lines: wire.lines.map((line) => ({ ...line, baseUom: line.baseUom ?? baseUomOf(line.itemId) })),
  };
}

/** The item's own unit, which is what the backend labels a quantity with. */
function baseUomOf(itemId: string): string {
  return state.items.find((i) => i.id === itemId)?.baseUom ?? 'kg';
}

/** The item's category, for the grading and stock filters. */
function categoryOfItem(itemId: string): string | undefined {
  return state.items.find((i) => i.id === itemId)?.category;
}

function toWirePurchase(purchase: MockPurchase): Purchase {
  const { fulfilmentDate: _date, ...wire } = purchase;
  // GET /purchases sends purchase_lines.uom on every line — the unit that
  // line's qty is in, defaulted to the item's base unit. Serialized here rather
  // than stored so it cannot drift from the item; without it the phone falls
  // back to kg and prints "40 kg" against 40 pieces.
  return {
    ...wire,
    lines: wire.lines.map((line) => ({ ...line, uom: line.uom ?? baseUomOf(line.itemId) })),
  };
}

function toWireStockIn(stockIn: MockStockIn): StockIn {
  const { fulfilmentDate: _date, purchaseLineId: _line, ...wire } = stockIn;
  // Same reason as the purchase line above: GET /stock-ins labels qty with the
  // item's own unit, so the receipt lists must not assume kg either.
  return {
    ...wire,
    baseUom: wire.baseUom ?? baseUomOf(wire.itemId),
    category: wire.category ?? categoryOfItem(wire.itemId),
  };
}

/**
 * Serves a mock response for known /api/v1 paths; returns null for anything
 * else so the caller can fall through to the real network.
 */
export async function handleMockRequest(
  path: string,
  method: HttpMethod,
  body: unknown,
): Promise<ApiResponse | null> {
  const [rawPath, rawQuery] = path.split('?');
  if (!rawPath.startsWith('/api/v1/')) return null;
  const route = rawPath.slice('/api/v1'.length).replace(/\/+$/, '');
  const query = parseQuery(rawQuery);
  const date = query.date || todayISO();

  let response: ApiResponse | null = null;
  if (method === 'GET' && route === '/vendors') {
    // Request #4: filtered to an item's suppliers when asked, falling back to
    // the whole book when the item has none — same rule as the server.
    const forItem = query.itemId;
    if (forItem) {
      const ids = state.itemVendors.filter((iv) => iv.itemId === forItem).map((iv) => iv.vendorId);
      response = ok({
        vendors: ids.length > 0 ? state.vendors.filter((v) => ids.includes(v.id)) : state.vendors,
      });
    } else {
      response = ok({ vendors: state.vendors });
    }
  } else if (method === 'GET' && /^\/items\/[^/]+\/vendors$/.test(route)) {
    const itemId = route.split('/')[2];
    const mine = state.itemVendors.filter((iv) => iv.itemId === itemId);
    response = ok({
      vendors: mine.map((iv) => {
        const v = state.vendors.find((x) => x.id === iv.vendorId);
        return { vendorId: iv.vendorId, name: v?.name ?? iv.vendorId, status: 'active' };
      }),
      allVendorsOffered: mine.length === 0,
    });
  } else if (method === 'GET' && route === '/items') {
    const q = (query.q ?? '').trim().toLowerCase();
    const suppliedBy = query.suppliedBy;
    const items = q
      ? state.items.filter(
          (i) =>
            i.nameEn.toLowerCase().includes(q) ||
            i.nameHi.includes(query.q ?? '') ||
            i.productCode.toLowerCase().includes(q),
        )
      : state.items;
    // Improvement #3: narrow to what this vendor is assigned to supply. A
    // vendor with no assignments falls through to every item, matching the
    // server — otherwise a new vendor could not be bought from at all.
    const assigned = suppliedBy
      ? state.itemVendors.filter((iv) => iv.vendorId === suppliedBy).map((iv) => iv.itemId)
      : [];
    response = ok({
      items: assigned.length > 0 ? items.filter((i) => assigned.includes(i.id)) : items,
    });
  } else if (method === 'GET' && route === '/analytics/top-items') {
    // Recent demand vs what went out, so the buy screen's shortfall badge has
    // something to show offline. Onion and Okra sit under the 90% alert line;
    // Tomato and Potato are healthy and must stay unbadged.
    response = ok({
      rows: [
        { itemId: 'i-3', nameEn: 'Potato', demandedQty: '1500', soldQty: '1485', fillPct: '99', revenue: '29700', stores: 8, orderLines: 90 },
        { itemId: 'i-1', nameEn: 'Tomato', demandedQty: '980', soldQty: '941', fillPct: '96.02', revenue: '28230', stores: 8, orderLines: 88 },
        { itemId: 'i-2', nameEn: 'Onion', demandedQty: '860', soldQty: '498', fillPct: '57.91', revenue: '17430', stores: 8, orderLines: 81 },
        { itemId: 'i-4', nameEn: 'Okra', demandedQty: '350', soldQty: '287', fillPct: '82', revenue: '10045', stores: 6, orderLines: 44 },
      ],
    });
  } else if (method === 'GET' && route === '/purchases/progress') {
    response = ok({ progress: progressFor(date) });
  } else if (method === 'GET' && route === '/gate-pass') {
    // What was bought and has not arrived. The real endpoint computes this
    // server-side; the demo derives the same shape so the screen has work.
    const receivedLines = new Set(
      state.stockIns.map((si) => si.purchaseLineId).filter(Boolean) as string[],
    );
    const awaiting = state.purchases
      .filter((p) => p.fulfilmentDate === date)
      .flatMap((p) =>
        p.lines
          .filter((l) => !receivedLines.has(l.id))
          .map((l) => {
            const item = state.items.find((i) => i.id === l.itemId);
            const vendor = state.vendors.find((v) => v.id === p.vendorId);
            return {
              purchaseLineId: l.id,
              purchaseId: p.id,
              itemId: l.itemId,
              nameEn: item?.nameEn ?? '—',
              nameHi: item?.nameHi ?? '',
              vendorId: p.vendorId,
              vendorName: vendor?.name ?? '—',
              expectedQty: String(l.qty),
              uom: item?.baseUom ?? 'kg',
              rate: String(l.rate),
              itemBaseUom: item?.baseUom ?? 'kg',
              boughtBy: 'Demo Buyer',
              boughtAt: p.fulfilmentDate,
              // The demo buyer is somebody else, so every line is receivable —
              // otherwise the screen would be permanently empty offline.
              boughtByMe: false,
            };
          }),
      );
    response = ok({ awaiting });
  } else if (method === 'GET' && route === '/purchases') {
    response = ok({
      purchases: state.purchases.filter((p) => p.fulfilmentDate === date).map(toWirePurchase),
    });
  } else if (method === 'GET' && route === '/stock-ins') {
    response = ok({
      stockIns: state.stockIns.filter((s) => s.fulfilmentDate === date).map(toWireStockIn),
    });
  } else if (method === 'POST' && route === '/purchases/quick-vendor') {
    const b = asRecord(body);
    const v: Vendor = {
      id: nextId('v'),
      name: String(b.name ?? '').trim(),
      type: b.type === 'farm' ? 'farm' : 'mandi',
      phone: String(b.phone ?? ''),
      balance: 0,
    };
    state.vendors.push(v);
    response = ok(v, 201);
  } else if (method === 'POST' && route === '/purchases') {
    response = createPurchase(asRecord(body));
  } else if (method === 'POST' && route === '/stock-ins') {
    response = createStockIn(asRecord(body));
  } else if (method === 'POST' && /^\/stock-ins\/[^/]+\/confirm$/.test(route)) {
    response = confirmStockIn(route.split('/')[2]);
  } else if (method === 'POST' && route === '/media') {
    // Body is FormData; the mock just hands back an id.
    response = ok({ id: nextId('m') }, 201);
  } else if (method === 'POST' && route === '/gradings') {
    response = createGrading(asRecord(body));
  } else if (method === 'GET' && route === '/stock/current') {
    response = stockCurrent();
  } else if (method === 'POST' && route === '/stock/counts') {
    response = createStockCount(asRecord(body));
  } else if (method === 'GET' && route === '/channels') {
    response = ok({ channels: state.channels });
  } else if (method === 'GET' && route === '/work-orders') {
    // The real backend scopes packers to their own orders via the bearer
    // token; the mock has no auth context, so it returns all orders and the
    // packer view filters by assignedUserId client-side.
    response = ok({
      workOrders: state.workOrders.filter((o) => o.date === date).map(toWireWorkOrder),
    });
  } else if (method === 'POST' && route === '/work-orders') {
    response = createWorkOrder(asRecord(body));
  } else if (method === 'POST' && /^\/work-order-lines\/[^/]+\/packing$/.test(route)) {
    response = createPacking(route.split('/')[2], asRecord(body));
  } else if (method === 'POST' && /^\/work-order-lines\/[^/]+\/reopen$/.test(route)) {
    response = reopenPackingLine(route.split('/')[2]);
  } else if (method === 'GET' && /^\/work-order-lines\/[^/]+\/label$/.test(route)) {
    response = labelFor(route.split('/')[2]);
  } else if (method === 'GET' && /^\/work-order-lines\/[^/]+\/print-jobs$/.test(route)) {
    response = listPrintJobs(route.split('/')[2]);
  } else if (method === 'POST' && /^\/work-order-lines\/[^/]+\/print-jobs$/.test(route)) {
    response = createPrintJob(route.split('/')[2], asRecord(body));
  } else if (method === 'PATCH' && /^\/print-jobs\/[^/]+$/.test(route)) {
    response = patchPrintJob(route.split('/')[2], asRecord(body));
  } else if (method === 'GET' && route === '/packing/board') {
    response = ok({ workers: boardFor(date), bases: boardBases(date) });
  } else if (method === 'GET' && route === '/packing/workers') {
    response = ok({ workers: state.packingWorkers });
  } else if (method === 'GET' && route === '/packing/assignable') {
    response = assignableFor(date, query);
  } else if (method === 'POST' && route === '/packing/assign') {
    response = assignMock(asRecord(body));
  } else if (method === 'GET' && route === '/segregation') {
    response = ok({
      stores: state.segregation.filter((s) => s.date === date).map(toWireSegregationStore),
    });
  } else if (method === 'PATCH' && /^\/segregation\/lines\/[^/]+$/.test(route)) {
    response = patchSegregationLine(route.split('/')[3], asRecord(body));
  } else if (method === 'POST' && /^\/segregation\/stores\/[^/]+\/complete$/.test(route)) {
    response = completeSegregationStore(route.split('/')[3], asRecord(body));
  } else if (method === 'GET' && route === '/drivers') {
    response = ok({ drivers: state.drivers });
  } else if (method === 'POST' && route === '/dispatches/quick-driver') {
    const b = asRecord(body);
    const drv = {
      userId: nextId('u'),
      name: String(b.name ?? '').trim(),
      phone: String(b.phone ?? '').trim(),
      licenseNumber: '',
      licenseExpiry: todayISO(),
    };
    state.drivers.push(drv);
    response = ok(drv, 201);
  } else if (method === 'POST' && route === '/dispatches') {
    // Demo stub: turn the selected stores into a dispatch with the day's
    // confirmed segregation lines so the trip screen has something to show.
    const b = asRecord(body);
    const storeIds = Array.isArray(b.stores) ? b.stores.map((s) => asRecord(s).storeId as string) : [];
    const driver = state.drivers.find((d) => d.userId === b.driverUserId);
    const lines = state.segregation
      .filter((s) => s.date === date && storeIds.includes(s.storeId))
      .flatMap((s) =>
        s.lines
          .filter((l) => l.status === 'confirmed')
          .map((l) => ({
            id: nextId('dl'), storeId: s.storeId, storeCode: s.storeCode,
            nameEn: l.nameEn, nameHi: l.nameHi ?? '', grade: l.grade,
            qty: qtyOf(l.confirmedQty ?? l.packedQty), received: false,
          })),
      );
    const created: MockDispatch = {
      id: nextId('d'),
      driverUserId: String(b.driverUserId ?? ''),
      driverName: driver?.name ?? '',
      vehicleNumber: String(b.vehicleNumber ?? ''),
      status: 'draft',
      date,
      lines,
    };
    state.dispatches.push(created);
    response = ok({ id: created.id, lines: lines.length }, 201);
  } else if (method === 'POST' && /^\/dispatches\/[^/]+\/confirm$/.test(route)) {
    const id = route.split('/')[2];
    const disp = state.dispatches.find((d) => d.id === id);
    if (disp) disp.status = 'confirmed';
    response = ok({ shortfalls: [] });
  } else if (method === 'GET' && route === '/dispatches') {
    // The real backend scopes drivers (DSP write_own) to their own trips via
    // the bearer token; the mock has no auth context, so it returns all
    // dispatches and the driver view filters by driverUserId client-side.
    response = ok({
      dispatches: state.dispatches.filter((d) => d.date === date).map(toWireDispatch),
    });
  } else if (method === 'GET' && /^\/dispatches\/[^/]+\/trip$/.test(route)) {
    response = tripFor(route.split('/')[2]);
  } else if (method === 'POST' && /^\/dispatches\/[^/]+\/depart$/.test(route)) {
    response = markTripTime(route.split('/')[2], 'departed');
  } else if (method === 'POST' && /^\/dispatches\/[^/]+\/return$/.test(route)) {
    response = markTripTime(route.split('/')[2], 'returned');
  } else if (method === 'POST' && /^\/dispatches\/[^/]+\/receivings$/.test(route)) {
    response = createReceiving(route.split('/')[2], asRecord(body));
  } else if (method === 'POST' && /^\/dispatches\/[^/]+\/rtv-notes$/.test(route)) {
    response = createRtvNote(route.split('/')[2], asRecord(body));
  } else if (method === 'GET' && route === '/crates/balances') {
    response = crateBalancesReport();
  } else if (method === 'POST' && route === '/crates/vendor-returns') {
    response = createVendorReturn(asRecord(body));
  } else if (method === 'POST' && route === '/crates/store-returns') {
    response = createStoreReturn(asRecord(body));
  }

  if (response) await delay(LATENCY_MS);
  return response;
}
