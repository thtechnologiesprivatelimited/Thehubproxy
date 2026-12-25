/**
 * Wire types for the /api/v1 backend (B3 "mandi morning" endpoints). These
 * mirror the backend contracts; optional fields are ones the contract does
 * not guarantee but the mock (and newer backends) provide.
 */

export interface Vendor {
  id: string;
  name: string;
  type: string;
  phone: string;
  balance: number;
}

export interface Item {
  id: string;
  productCode: string;
  nameEn: string;
  nameHi: string;
  /** The unit this item is counted in — 'kg' for loose produce, 'pack' for a
   *  marketplace SKU. Never assume kg; the quantity field is labelled from it. */
  baseUom: string;
  /**
   * Tare weight of one crate in kg (gross − crates × crateKg = net).
   *
   * The wire type is NOT a number: the real API sends a decimal STRING
   * ("25.000") like every other dec field, and null for the many items that
   * have no crate weight at all. The mock sends a plain number, so anything
   * that assumes one (`crateKg.toFixed()`) passes in the mock and crashes on
   * real data. Read it through crateKgOf().
   */
  crateKg: number | string | null;
  /**
   * How much of the base unit one of each other unit is — {crate: 20, sack: 25}.
   *
   * This is what lets a buyer record what the VENDOR sold them. The buying list
   * is written in the customer's units; the mandi sells in sacks, bags and
   * dozens, and making the buyer convert in their head at 5am is how a wrong
   * figure gets typed.
   *
   * Values arrive as JSON numbers from both the real API and the mock.
   */
  /**
   * Item category (Vegetable, Fruit, …), for the category filters. Optional
   * because an older server omits it, in which case no filter is offered
   * rather than every item landing in an invented bucket.
   */
  category?: string;
  uomConversions?: Record<string, number> | null;
}

/** crateKg as a usable number; 0 when the item has no crate weight. */
export function crateKgOf(item: { crateKg?: number | string | null }): number {
  const n = Number(item.crateKg ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export interface ProgressRow {
  itemId: string;
  nameEn: string;
  nameHi: string;
  /** Unit the figures are in — not always kg, a marketplace SKU is packs. */
  baseUom: string;
  /** Item category (Vegetable, Fruit, …), for the buying screen's filter.
   *  Absent on an older server, in which case no filter is offered. */
  category?: string;
  /**
   * Set when this row is several SKUs bought as one line — "Baby Potato",
   * covering the 300 gm and 500 gm packs. The figures below are the sum across
   * its members, and a purchase is recorded against the group.
   */
  buyGroup?: string;
  /** How many SKUs the row stands for. Absent or 0 for a plain item. */
  memberCount?: number;
  /** Decimal STRINGS on the wire (see the note on SegregationLine). `>` and
   *  `-` coerce, but sorting does not: "10" sorts before "9". Use qtyOf(). */
  required: number | string;
  purchased: number | string;
  remaining: number | string;
  /** Loose stock already on hand (A+B+U), decimal string; helps avoid over-buying. */
  onHand?: number | string;
  /**
   * The unit `onHand` is in — the ITEM's own unit, which is not always the unit
   * this line is bought in. Stock is held per item, not per buy line, so a row
   * asking for 20 pieces can be sitting on 40 kg. Label it with this, never
   * with `baseUom`, which on this row means the BUYING unit.
   */
  onHandUom?: string;
  /**
   * What the stores ordered, before buffer and before stock was netted off.
   *
   * `required` is the system's SUGGESTION and already has stock deducted.
   * Showing it alone, above an "in stock" line, invited the buyer to subtract
   * the same stock twice. Absent on an older server.
   */
  ordered?: number | string;
}

export type RateStatus = 'provisional' | 'final';

export interface PurchaseLine {
  id: string;
  itemId: string;
  nameEn: string;
  nameHi?: string;
  qty: number;
  /**
   * The unit `qty` is expressed in — purchase_lines.uom, which the backend
   * defaults to the item's own base unit: 'piece' for counted produce, 'kg'
   * for weighed. Absent on an older server, where the screens assumed kg and
   * printed it for everything, so 40 avocados read as "40 kg".
   */
  uom?: string;
  rate: number;
  rateStatus: RateStatus;
  cratesTaken: number;
  stockInId: string | null;
}

export interface Purchase {
  id: string;
  /** Not in the original contract; served by the mock and needed for stock-in POSTs. */
  vendorId?: string;
  vendorName: string;
  paymentStatus: string;
  status: string;
  lines: PurchaseLine[];
}

export interface StockIn {
  id: string;
  itemId: string;
  nameEn: string;
  nameHi?: string;
  vendorName: string;
  /** Item category, for the filter above the grading queue. Absent on an
   *  older server, in which case no filter is offered. */
  category?: string;
  /**
   * Decimal STRINGS on the wire, like every other quantity here — the server
   * selects them as trim_scale(...)::text.
   *
   * These three were typed `number` and are not. Nothing caught it: TypeScript
   * was satisfied because the contract lied, the unit tests seeded numbers, and
   * the mock server seeded numbers — so grading behaved differently offline
   * than against the real API. It survived only because `-` coerces; any `+`,
   * `===`, `.toFixed()` or sort was silently wrong. Read them through qtyOf().
   */
  qty: number | string;
  rate: number | string;
  status: string;
  graded: boolean;
  excessQty: number | string;
  /**
   * Improvement #9: whether this receipt has been through the goods-in gate,
   * and whether the current user is the one who recorded it. The person who
   * recorded a receipt may not also verify it — the server refuses with 403 —
   * so the screen must not offer them the action.
   */
  gated?: boolean;
  recordedByMe?: boolean;
  /**
   * The unit qty is in — the item's own. Absent on an older server, in which
   * case the screen falls back to kg, which is what it always assumed.
   */
  baseUom?: string;
}

/**
 * GET /items/{id}/vendors — the suppliers ASSIGNED to an item, which is a
 * different question from the filtered vendor list: an item with none assigned
 * falls back to the whole book, so the two lists can be identical.
 */
export interface ItemVendorsResponse {
  vendors: { vendorId: string; name: string; status: string }[];
  /** True when nothing is assigned, so every vendor is being offered. */
  allVendorsOffered: boolean;
}

export interface VendorsResponse {
  vendors: Vendor[];
}

export interface VendorWasteRow {
  vendorId: string;
  vendor: string;
  inspected: string;
  reject: string;
  wastePct: string;
}

/** GET /api/v1/analytics/vendor-waste — a vendor's grading reject rate, shown
 *  at the mandi buy so the supervisor buys extra buffer from wasteful vendors. */
export interface VendorWasteResponse {
  vendors: VendorWasteRow[];
}

export interface TopItemRow {
  itemId: string;
  nameEn: string;
  demandedQty: string;
  soldQty: string;
  /** sold / demanded as a percentage; null when the item was never ordered. */
  fillPct: string | null;
  revenue: string;
  stores: number;
  orderLines: number;
}

/** GET /api/v1/analytics/top-items — recent demand against what actually went
 *  out. At the mandi this answers "did we run short of this last month?",
 *  which is the other half of the buy decision from vendor waste. */
export interface TopItemsResponse {
  rows: TopItemRow[];
}

export interface ItemsResponse {
  items: Item[];
}

export interface ProgressResponse {
  progress: ProgressRow[];
  /**
   * Whether the day's buying list has been released to buyers.
   *
   * The plan is built the moment an indent is imported so buying never waits on
   * an admin login, but it stays off the phones until somebody has looked at it
   * and released it — a plan built while codes are still in quarantine is real,
   * plausible and short. False means `progress` is empty BECAUSE it is not
   * released, which is a different thing from "nothing to buy today" and has to
   * read differently on screen.
   */
  released?: boolean;
}

export interface PurchasesResponse {
  purchases: Purchase[];
}

export interface StockInsResponse {
  stockIns: StockIn[];
}

export interface CreatePurchaseResponse {
  id: string;
  total: number;
  paymentStatus: string;
}

/** One flagged line from a 422 requiresConfirmation response; `line` is 1-based. */
export interface PurchaseDeviation {
  line: number;
  deviations: string[];
}

export interface RequiresConfirmationBody {
  requiresConfirmation: true;
  lines: PurchaseDeviation[];
}

export interface CreateStockInResponse {
  id: string;
  netQty: number;
  excessQty: number;
}

export interface ConfirmStockInResponse {
  khataCredit: number;
  excessQty: number;
}

export interface MediaResponse {
  id: string;
}

// ---- Stock count (physical count / variance) ----

export type StockGrade = 'A' | 'B' | 'U';

/**
 * Per-grade on-hand balances for one item (decimal strings, grades optional).
 *
 * A/B/U are the loose physical buckets a person can walk up to and count.
 * `P` is stock already packed into consumer packs — reserved, and by design
 * never hand-counted (see the CHECK on stock_adjustments). It still counts
 * toward `total`, so any breakdown that omits it will not reconcile.
 */
export interface StockCurrentByGrade {
  A?: string;
  B?: string;
  U?: string;
  P?: string;
}

export interface StockCurrentRow {
  itemId: string;
  nameEn: string;
  /** Not in the base contract; the mock (and newer backends) provide it for the Hindi UI. */
  nameHi?: string;
  /**
   * The unit every quantity on this row is in. Absent on an older server, where
   * the screens assumed kg — so a count of 34 avocados read as "34 kg".
   */
  baseUom?: string;
  /**
   * Item category, for the filter above the stock list. Optional because an
   * older server does not send it — the filter then simply has nothing to
   * offer, rather than every row falling into an invented "Other".
   */
  category?: string;
  /**
   * The item's other units as {unit: factor-to-base}, so a count can be entered
   * in the unit the stock is actually stacked in. Shares the shape of
   * Item.uomConversions deliberately: buyUnits.ts reads both.
   */
  uomConversions?: Record<string, number> | null;
  byGrade: StockCurrentByGrade;
  /** Sum across grades, decimal string. */
  total: string;
}

export interface StockCurrentResponse {
  stock: StockCurrentRow[];
}

/**
 * 201 body of POST /stock/counts. All quantities are decimal STRINGS;
 * variance = countedQty − systemQty (negative = shrinkage). newQty is the
 * on-hand balance the count leaves behind (equals countedQty).
 */
export interface StockCountResponse {
  id: string;
  grade: StockGrade;
  systemQty: string;
  countedQty: string;
  variance: string;
  newQty: string;
}

// ---- B4 packing / printing / segregation ----

export type PackGrade = 'A' | 'B';

/**
 * Mirrors work_order_lines.status in migrations/0005_packing.sql. The backend
 * emits 'assigned' for an unstarted line — never 'pending' — and advances a
 * packed line to 'labeled' once labels print and 'segregated' once it moves to
 * segregation. Keep this union in step with that CHECK constraint: an unmapped
 * value renders as a blank chip with an undefined tone.
 */
export type WorkOrderLineStatus =
  | 'assigned'
  | 'in_progress'
  | 'packed'
  | 'labeled'
  | 'segregated'
  | 'cancelled';

export interface WorkOrderLine {
  id: string;
  itemId: string;
  nameEn: string;
  nameHi: string;
  grade: PackGrade;
  targetQty: number;
  /**
   * Nullable: the column is nullable and the API sends `*int`, so this arrives
   * as `null` whenever the supervisor did not set a pack count. Declaring it a
   * plain `number` is what let a `null` reach a <Text>, where React renders it
   * as nothing — the packer saw an empty box where a figure belonged.
   */
  packCount: number | null;
  /** Nullable: pck.go sends *string. Both consumers already guard it, but
   *  the type said otherwise — the same lie that hid packCount above. */
  storeCode: string | null;
  status: WorkOrderLineStatus;
  /** FR-PCK-02: the labeling target is channel AND store, not store alone. */
  channelName?: string | null;
  /** The item's category — used to filter the packing orders list. */
  category?: string;
  /** FR-PCK-02: dispatch/labeling instructions from the supervisor. */
  prepNotes?: string;
  packedQty: number;
  /**
   * Packing UOM: 'kg' weighs; 'pack' counts discrete SKUs (a count-ordered item
   * like Apple Royal Gala "2 units"). In 'pack' mode the packer works in packs
   * and the app converts to kg with kgPerPack; kgPerPack is null when the pack
   * weight hasn't been set (can't pack by unit yet).
   */
  uomMode: 'kg' | 'pack';
  kgPerPack: string | null;
  unitsPerPack: number | null;
  /**
   * The marketplace pack spec verbatim ("3Units(350-380g)") — carries the
   * pieces-per-pack and the weight range so the packer knows what one pack is.
   */
  packLabel?: string;
  /**
   * Catch-weight config (FR-ITM-15): when true the item is sold by actual
   * weight, so the packer's weight per pack should sit within
   * nominalPackWeight ± weightVariancePct — the app hints when it doesn't.
   */
  catchWeight?: boolean;
  nominalPackWeight?: string | null;
  weightVariancePct?: string | null;
  /**
   * The unit every quantity on this line is in — the item's own. Absent on an
   * older server, where the screens assumed kg and printed it for everything.
   */
  baseUom?: string;
  /**
   * The article this line packs for on its channel: the marketplace SKU code
   * and how much of the item's base unit one ordered pack is (e.g. "0.265" kg
   * for a 265 g French Beans pack). The list divides target/packed by packQty
   * to read in whole PACKS ("83 packs × 265 g") and groups lines that share
   * (channel, item, packQty) into one article across stores. Both absent when
   * the item has no active link on the line's channel.
   */
  channelCode?: string | null;
  packQty?: string | null;
}

/**
 * Straight from the migration's CHECK constraint:
 *   status = ANY (ARRAY['assigned','in_progress','done','cancelled'])
 *
 * Typed as a union, not `string`, because `string` is what let the mock server
 * invent a `'completed'` status the API can never emit — and code written
 * against the mock's spelling then falls through to a generic branch against
 * the real backend, silently and only in production.
 */
export type WorkOrderStatus = 'assigned' | 'in_progress' | 'done' | 'cancelled';

export interface WorkOrder {
  id: string;
  assignedName: string;
  assignedUserId: string;
  status: WorkOrderStatus;
  lines: WorkOrderLine[];
}

export interface WorkOrdersResponse {
  workOrders: WorkOrder[];
}

/** 201 body of POST /work-order-lines/{lineId}/packing. */
export interface PackingResultResponse {
  id: string;
  lineStatus: WorkOrderLineStatus;
}

export type LabelSymbology = 'EAN13' | 'Code128';

/** GET /work-order-lines/{lineId}/label — everything the TSPL renderer needs. */
export interface LabelPayload {
  itemName: string;
  /** Scannable content for the barcode (EAN digits or Code128 text). */
  channelCode: string;
  symbology: LabelSymbology;
  packSize: string;
  packDate: string;
  storeCode: string;
  price?: number;
  grade: string;
  channel: string;
  footer?: string;
  defaultCount: number;
}

/** 201 body of POST /work-order-lines/{lineId}/print-jobs. */
export interface PrintJobResponse {
  id: string;
  count: number;
}

export interface BoardWorker {
  userId: string;
  name: string;
  target: number;
  packed: number;
  openLines: number;
  atRisk: boolean;
}

/** An item still in the pool — handed to no packer (admin board's Unassigned). */
export interface BoardOrphan {
  lineId: string;
  itemName: string;
  category: string;
  baseUom: string;
  targetQty: string;
  storeCode: string | null;
  channelName: string | null;
  hasSupervisor: boolean;
}

export interface PackingBoardResponse {
  workers: BoardWorker[];
  /** Pool items no packer holds yet. */
  unassigned?: BoardOrphan[];
  /**
   * The distinct base units across the day's allotted items. A worker's target
   * already sums across their items, so it only has a unit when this has
   * exactly one entry — a total spanning kg and piece must not claim either.
   */
  bases?: string[];
}

export interface PackingWorker {
  id: string;
  name: string;
  role: string;
}

export interface PackingWorkersResponse {
  workers: PackingWorker[];
}

/**
 * One line on the supervisor's Assign feed: a pooled (or already-assigned)
 * packing line in the categories they supervise. woPackerId is the packer the
 * whole work order is bound to, if any — the exclusivity lock.
 */
export interface AssignableLine {
  lineId: string;
  workOrderId: string;
  itemName: string;
  category: string;
  grade: string;
  baseUom: string;
  targetQty: string;
  storeCode: string | null;
  channelId: string | null;
  channelName: string | null;
  status: WorkOrderLineStatus;
  assignedPackerId: string | null;
  assignedPackerName: string | null;
  woPackerId: string | null;
}

export interface AssignableResponse {
  lines: AssignableLine[];
}

/** POST /packing/assign — hand the given lines to one packer. */
export interface AssignRequest {
  packerId: string;
  lineIds: string[];
}

export interface AssignResponse {
  assigned: number;
}

export interface Channel {
  id: string;
  name: string;
  code: string;
  idScheme: string;
  adapterKey: string;
  activeFormatVersion: number;
  status: string;
}

export interface ChannelsResponse {
  channels: Channel[];
}

export interface CreateWorkOrderResponse {
  id: string;
}

/** One item the generator could not allot, and why (usually no graded stock). */
export interface GenerateSkip {
  item: string;
  reason: string;
}

/** POST /packing/generate — builds the day's plan from the imported orders. */
export interface GeneratePlanResponse {
  created: number;
  workOrders: number;
  skipped: GenerateSkip[];
  /** Present only when nothing could be assigned. */
  message?: string;
}

export type SegregationLineStatus = 'pending' | 'confirmed';

export interface SegregationLine {
  id: string;
  itemId: string;
  nameEn: string;
  /** Not in the original contract; the mock (and newer backends) provide it. */
  nameHi?: string;
  /**
   * The unit every quantity on this line is in — the item's own base unit.
   * Absent on an older server, where the screens assumed kg and printed it for
   * everything, so 5 avocados read as "5 kg".
   */
  baseUom?: string;
  grade: string;
  /**
   * Decimal quantities. The live backend serialises these as STRINGS to keep
   * full precision; the mock sends numbers. Coerce with Number() before any
   * arithmetic — `+` on two of these concatenates.
   */
  packedQty: number | string;
  confirmedQty: number | string | null;
  status: SegregationLineStatus;
  poQty: number | string;
  /** packedQty − poQty (nonzero renders as an amber badge). String on the wire. */
  delta: number | string;
}

export interface SegregationStore {
  storeId: string;
  storeCode: string;
  /** The store's channel, used to filter the store list. */
  channel?: string;
  complete: boolean;
  lines: SegregationLine[];
}

export interface SegregationResponse {
  stores: SegregationStore[];
}

// ---- B5 driver trips / store receiving / returns ----

export interface TripLine {
  id: string;
  storeCode: string;
  /**
   * Not in the original GET /dispatches/{id}/trip contract — the mock (and
   * the backend, once it adds it) provide it. Receiving/RTV POSTs need a
   * storeId; when absent the client groups by storeCode and falls back to
   * the storeCode as the store identifier.
   */
  storeId?: string;
  nameEn: string;
  nameHi: string;
  grade: string;
  qty: number;
  /**
   * True once a receiving has covered this line. The backend now always sends
   * it; before that it was mock-only, so a reopened trip could not tell a
   * delivered store from a pending one and re-offered "Record receiving" on
   * goods already signed for. Optional so an older server still parses.
   */
  received?: boolean;
  /**
   * Gate scans captured against this line (FR-DSP-06). The trip payload sends
   * them; optional so older servers and the list-payload fallback still parse.
   */
  scans?: GateScan[];
  /**
   * The unit every quantity on this line is in — the item's own. Absent on an
   * older server, where the screens assumed kg and printed it for everything.
   */
  baseUom?: string;
}

/** One barcode scanned at the gate against a dispatch line (FR-DSP-06). */
export interface GateScan {
  barcode: string;
  gate?: string;
  driverId?: string;
  scannedBy?: string;
  ts?: string;
}

/** Reply from POST /dispatch-lines/{id}/scan — the running scan count. */
export interface GateScanResponse {
  ok: boolean;
  scanCount: number;
  /**
   * Whether the barcode matched the code this line's label was printed from.
   *
   * `false` means the wrong box may be going on the van — the scan is still
   * recorded and the trip is not blocked, because a torn or reprinted label is
   * ordinary at the gate. `null`/absent means there was nothing to compare
   * against (the item has no code on this store's channel), which must NOT be
   * shown as a mismatch.
   */
  matched?: boolean | null;
  /** What the label should have read. Only sent when `matched` is false. */
  expected?: string;
}

export interface Dispatch {
  id: string;
  driverName: string;
  driverUserId: string;
  vehicleNumber: string;
  status: string;
  /**
   * GET /dispatches sends a line COUNT here; the mock sends the lines
   * themselves. Read it through dispatchLineCount()/dispatchLines() in
   * features/dispatch/tripLines — `.length` on a number is silently
   * undefined, so a direct read renders a blank count against the real
   * backend and throws when the lines are iterated.
   */
  lines: TripLine[] | number;
}

/**
 * GET /drivers — a driver with a licence on file. The backend refuses
 * free-text drivers, so this list is the only source for a trip's driver.
 */
export interface DriverProfile {
  userId: string;
  name: string;
  phone: string;
  licenseNumber: string;
  licenseExpiry: string;
  /** Backend convenience flag: the licence lapses within the warning window. */
  expiringSoon?: boolean;
}

export interface DriversResponse {
  drivers: DriverProfile[];
}

/** 201 body of POST /dispatches; `lines` is how many segregation lines loaded. */
export interface CreateDispatchResponse {
  id: string;
  lines: number;
}

export interface DispatchesResponse {
  dispatches: Dispatch[];
}

/** One item shipped short at send-off because packed stock ran out. */
export interface DispatchShortfall {
  itemId: string;
  nameEn: string;
  /**
   * The unit `ordered`, `shipped` and `short` are in — the item's own base
   * unit. Absent on an older server, where the screens printed kg regardless,
   * so "short 4 pieces" read as "short 4 kg".
   */
  baseUom?: string;
  ordered: string;
  shipped: string;
  short: string;
}

/** 200 body of POST /dispatches/{id}/confirm (send-off). */
export interface ConfirmDispatchResponse {
  ok: boolean;
  /** Items the van went short on; empty when packed stock covered everything. */
  shortfalls: DispatchShortfall[];
}

/** Containers loaded for one store on this trip (FR-DSP-05). */
export interface TripContainer {
  storeId: string;
  storeCode: string;
  assetType: string;
  count: number;
}

/** GET /dispatches/{id}/trip. */
export interface TripResponse {
  vehicleNumber: string;
  status: string;
  lines: TripLine[];
  /**
   * FR-DSP-08: the driver must see container counts per store offline, so they
   * ride along with the trip rather than needing a second request. Optional
   * because a trip recorded before this shipped has none.
   */
  containers?: TripContainer[];
  /**
   * Request #10: when the vehicle actually left and came back, ISO timestamps
   * set by the driver. Distinct from the confirmation, which is when the trip
   * was signed off — a trip confirmed at 05:00 and driven at 06:30 looks the
   * same without these. Both optional: a trip in progress has a departure and
   * no return, and one recorded before this shipped has neither.
   */
  departedAt?: string | null;
  returnedAt?: string | null;
}

/**
 * 200 body of POST /stock-ins/{id}/gate (request #6). `difference` is
 * verified − recorded as a decimal STRING, negative when less arrived than was
 * claimed — which is the case the whole feature exists to surface.
 */
export interface GateResponse {
  ok: boolean;
  recordedQty: string;
  verifiedQty: string;
  difference: string;
  mismatch: boolean;
  hasProof: boolean;
}

/** Reason for rejecting goods at the store gate (required when gateRejectedQty > 0). */
export type GateReasonCode = 'quality' | 'late' | 'no_space' | 'other';

/** 201 body of POST /dispatches/{id}/receivings. */
export interface CreateReceivingResponse {
  receivingId: string;
  /** True when gate rejections were booked onto an RTV note. */
  rtvNoteCreated: boolean;
}

/** 201 body of POST /dispatches/{id}/rtv-notes. */
export interface CreateRtvNoteResponse {
  id: string;
}

export type CrateAssetType = 'crate' | 'insulated_box';

/** 201 body of POST /crates/store-returns. */
export interface CreateStoreReturnResponse {
  id: string;
}

/** 201 body of POST /crates/vendor-returns (backend replies { ok: true }). */
export interface CreateVendorReturnResponse {
  id?: string;
  ok?: boolean;
}

/** A vendor we still owe returnable crates (FR-CRT-06 dashboard, vendor side). */
export interface CrateVendorBalance {
  vendorId: string;
  name: string;
  /** Outstanding crate count as a decimal string, matching the backend. */
  crates: string;
  ageDays: number;
}

/** A store's outstanding returnable assets (dashboard, store side). */
export interface CrateStoreBalance {
  storeId: string;
  storeName: string;
  channel: string;
  assetType: CrateAssetType;
  outstanding: string;
}

/**
 * GET /crates/balances: the crate dashboard, both sides (FR-CRT-06).
 *
 * The live backend names these `vendorSide`/`storeSide`; the mock names them
 * `vendors`/`stores`. Read them through crateVendors()/crateStores() below —
 * picking one name silently yields an empty list against the other server.
 */
/** One crate/box movement (GET /crates/movements) — the returns history. */
export interface CrateMovement {
  ts: string;
  side: 'store' | 'vendor';
  party: string;
  assetType: CrateAssetType;
  count: number;
  /** 'out' = issued to the party; 'back' = returned to us. */
  direction: 'out' | 'back';
  /** Ledger ref_type: store_return, crate_return, dispatch, opening_balance… */
  reason: string;
  by: string;
}

export interface CrateMovementsResponse {
  movements: CrateMovement[];
}

export interface CrateBalancesResponse {
  vendors?: CrateVendorBalance[];
  stores?: CrateStoreBalance[];
  vendorSide?: CrateVendorBalance[];
  storeSide?: CrateStoreBalance[];
}

export function crateVendors(data: CrateBalancesResponse | undefined): CrateVendorBalance[] {
  return data?.vendorSide ?? data?.vendors ?? [];
}

export function crateStores(data: CrateBalancesResponse | undefined): CrateStoreBalance[] {
  return data?.storeSide ?? data?.stores ?? [];
}

/**
 * One purchase line the gatekeeper has still to receive.
 *
 * The list the phone used to build for itself, by fetching every purchase and
 * every receipt for the date and diffing them. Receiving therefore began with a
 * person deciding what to key; now it begins with a list of work.
 */
export interface AwaitingDelivery {
  purchaseLineId: string;
  purchaseId: string;
  itemId: string;
  nameEn: string;
  nameHi: string;
  vendorId: string;
  vendorName: string;
  /** What was bought, in the unit it was bought in — what to count. */
  expectedQty: string;
  uom: string;
  rate: string;
  itemBaseUom: string;
  boughtBy: string;
  boughtAt: string;
  /**
   * The caller recorded this purchase, so they may not receive it — the rule
   * the goods-in gate exists for. Shown as a reason rather than discovered as
   * a 403 after filling the form in.
   */
  boughtByMe: boolean;
}

export interface AwaitingResponse {
  awaiting: AwaitingDelivery[];
}

/** What the gate pass did: stock in, money owed, and a ticket if it disagreed. */
export interface GatePassResponse {
  ok: boolean;
  stockInId: string;
  /** Received less damaged, in the item's own unit. */
  enteredStock: string;
  baseUom: string;
  excessQty: string;
  khataCredit: string;
  photos: number;
  ticketId?: string;
  ticketKind?: string;
}

/**
 * A line a van brought back, waiting to be looked at. The gate screen needs
 * enough here to identify the crate without a second call — what it is, how
 * much, from which store, and who drove it.
 */
export interface AwaitingReturn {
  id: string;
  dispatchId: string;
  nameEn: string;
  nameHi: string;
  grade: string;
  storeCode: string;
  qty: string;
  uom: string;
  type: string;
  reasonCode: string;
  driverName: string;
  vehicle: string;
  reinspected: boolean;
  /** What the check found, once it has happened. */
  goodQty: string | null;
  wasteQty: string | null;
}

export interface AwaitingReturnsResponse {
  date: string;
  lines: AwaitingReturn[];
  /** How many are still unchecked — the number that is actually the work. */
  pending: number;
}
